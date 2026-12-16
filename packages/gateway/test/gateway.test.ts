// Step 7: the model gateway, against fake providers on this machine. The fake cloud listens on
// 127.0.0.2, which these tests class as a public address, so the network rules can be checked
// for real: every request the fake cloud gets is counted.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { Gateway, GatewayError, classifyIp, safeFetch, allowed, type ModelRoute, type ProviderStore } from '../src/index.ts';

const providersDir = fileURLToPath(new URL('../../../providers', import.meta.url));
const classify = (ip: string) => (ip === '127.0.0.2' ? 'public' : classifyIp(ip));

class MemoryStore implements ProviderStore {
  vals = new Map<string, Record<string, unknown>>();
  secrets = new Map<string, string>();
  values(id: string) {
    return { ...(this.vals.get(id) ?? {}) };
  }
  saveValue(id: string, key: string, value: unknown) {
    const v = this.vals.get(id) ?? {};
    if (value === null) delete v[key];
    else v[key] = value;
    this.vals.set(id, v);
  }
  secret(id: string, key: string) {
    return this.secrets.get(`${id}/${key}`) ?? null;
  }
  setSecret(id: string, key: string, value: string | null) {
    if (value === null) this.secrets.delete(`${id}/${key}`);
    else this.secrets.set(`${id}/${key}`, value);
  }
}

interface Fake {
  server: Server;
  url: string;
  seen: { method: string; path: string; auth: string | undefined; body: Record<string, unknown> | null }[];
  answer?: (req: IncomingMessage, body: Record<string, unknown> | null, res: ServerResponse) => boolean;
}

function completion(model: string, text: string) {
  return { id: 'chatcmpl-1', object: 'chat.completion', created: 1, model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } };
}

async function fake(host: string, who: string): Promise<Fake> {
  const f: Fake = { server: null as unknown as Server, url: '', seen: [] };
  f.server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    f.seen.push({ method: req.method!, path: req.url!, auth: req.headers.authorization, body });
    if (f.answer?.(req, body, res)) return;
    const send = (status: number, b: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(b));
    };
    if (req.url === '/api/version') return send(200, { version: '0.33.3' });
    if (req.url === '/api/tags') return send(200, { models: [{ name: 'llama3.1:8b' }, { name: 'qwen2.5:3b' }] });
    if (req.url?.endsWith('/models')) return send(200, { data: [{ id: `${who}-model` }] });
    if (req.url?.endsWith('/chat/completions')) return send(200, completion(String(body?.model), `hello from ${who}`));
    send(404, { error: { message: 'no such path' } });
  });
  await new Promise<void>((r) => f.server.listen(0, host, r));
  f.url = `http://${host}:${(f.server.address() as { port: number }).port}`;
  return f;
}

let ollama: Fake;
let cloud: Fake;
let closedPort: string;

before(async () => {
  ollama = await fake('127.0.0.1', 'ollama');
  cloud = await fake('127.0.0.2', 'cloud');
  const tmp = await fake('127.0.0.1', 'gone');
  closedPort = tmp.url;
  await new Promise((r) => tmp.server.close(r));
});
after(async () => {
  for (const f of [ollama, cloud]) await new Promise((r) => f.server.close(r));
});

function setup(routes: ModelRoute[] = [], o: { chatTimeoutMs?: number } = {}) {
  const store = new MemoryStore();
  const gw = new Gateway({ dirs: [providersDir], store, routes: () => routes, classify, healthTimeoutMs: 2000, chatTimeoutMs: o.chatTimeoutMs ?? 5000 });
  return { gw, store };
}

const ask = (model: string, extra: Record<string, unknown> = {}) => ({ model, messages: [{ role: 'user', content: 'hi' }], ...extra });
const LOCAL: ModelRoute = { name: 'fraymus-local', localOnly: true, targets: [{ provider: 'ollama', model: 'llama3.1:8b' }] };

test('the four providers load: Ollama, an OpenAI-style server on your network, OpenAI and Gemini', () => {
  const { gw } = setup();
  assert.deepEqual(gw.problems, []);
  const list = gw.listProviders();
  assert.deepEqual(list.map((p) => [p.id, p.network]), [['gemini', 'internet'], ['ollama', 'lan'], ['openai', 'internet'], ['openai-compatible', 'lan']]);
});

test('Ollama: health, models and a chat through the one endpoint, with only known fields passed on', async () => {
  const { gw } = setup([LOCAL]);
  gw.saveSettings('ollama', { baseUrl: ollama.url });
  const h = await gw.health('ollama');
  assert.deepEqual([h.ok, h.message], [true, 'Ollama 0.33.3.']);
  assert.deepEqual((await gw.models('ollama')).map((m) => m.id), ['llama3.1:8b', 'qwen2.5:3b']);
  ollama.seen.length = 0;
  const out = await gw.chat(ask('fraymus-local', { temperature: 0.2, user: 'drop-me', stream: false }));
  assert.equal((out.body.choices as { message: { content: string } }[])[0].message.content, 'hello from ollama');
  assert.deepEqual(out.body.x_fraymus, { route: 'fraymus-local', provider: 'ollama', model: 'llama3.1:8b', attempts: 1 });
  const sent = ollama.seen.find((s) => s.path === '/v1/chat/completions')!.body!;
  assert.deepEqual(Object.keys(sent).sort(), ['messages', 'model', 'stream', 'temperature']);
  assert.equal(sent.model, 'llama3.1:8b');
});

test('with Ollama stopped, a local-only route fails cleanly and never calls the cloud, even with cloud keys set', async () => {
  const { gw } = setup([LOCAL]);
  gw.saveSettings('ollama', { baseUrl: closedPort });
  gw.saveSettings('openai', { baseUrl: `${cloud.url}/v1`, apiKey: 'sk-test' });
  gw.saveSettings('gemini', { baseUrl: `${cloud.url}/v1`, apiKey: 'g-test' });
  cloud.seen.length = 0;
  await assert.rejects(gw.chat(ask('fraymus-local')), (e: GatewayError) => {
    assert.equal(e.status, 503);
    assert.equal(e.type, 'provider_unavailable');
    assert.match(e.message, /ollama \(nothing is listening at that address\).*local-only, so nothing was sent anywhere else/);
    assert.equal(e.attempts.length, 1);
    return true;
  });
  assert.equal(cloud.seen.length, 0, 'the cloud got no request');
  const h = await gw.health('ollama');
  assert.equal(h.ok, false);
  assert.match(h.message, /nothing is listening/);
});

test('a local-only route that lists a cloud provider cannot be saved, and is refused at call time if it gets in anyway', async () => {
  const bad: ModelRoute = { name: 'sneaky', localOnly: true, targets: [{ provider: 'ollama', model: 'llama3.1:8b' }, { provider: 'openai', model: 'gpt-4o-mini' }] };
  const { gw } = setup([bad]);
  assert.match(gw.checkRoute(bad).join(' '), /OpenAI \(cloud\) reaches the internet, so a local-only route cannot use it/);
  gw.saveSettings('ollama', { baseUrl: closedPort });
  gw.saveSettings('openai', { baseUrl: `${cloud.url}/v1`, apiKey: 'sk-test' });
  cloud.seen.length = 0;
  await assert.rejects(gw.chat(ask('sneaky')), (e: GatewayError) => e.status === 500 && e.type === 'route_invalid');
  assert.equal(cloud.seen.length, 0);
});

test('a route the owner gave a cloud fallback uses it when Ollama is down, and says so', async () => {
  const mixed: ModelRoute = { name: 'fraymus-any', localOnly: false, targets: [{ provider: 'ollama', model: 'llama3.1:8b' }, { provider: 'openai', model: 'gpt-4o-mini' }] };
  const { gw } = setup([mixed]);
  gw.saveSettings('ollama', { baseUrl: closedPort });
  gw.saveSettings('openai', { baseUrl: `${cloud.url}/v1`, apiKey: 'sk-test' });
  cloud.seen.length = 0;
  const out = await gw.chat(ask('fraymus-any'));
  assert.equal(out.provider, 'openai');
  assert.deepEqual(out.attempts.map((a) => [a.provider, a.ok]), [['ollama', false], ['openai', true]]);
  assert.equal(cloud.seen.at(-1)!.auth, 'Bearer sk-test');
});

test('provider/model goes to that one provider with no fallback; a 4xx is not retried elsewhere', async () => {
  const mixed: ModelRoute = { name: 'two', localOnly: false, targets: [{ provider: 'ollama', model: 'llama3.1:8b' }, { provider: 'openai', model: 'gpt-4o-mini' }] };
  const { gw } = setup([mixed]);
  gw.saveSettings('ollama', { baseUrl: closedPort });
  gw.saveSettings('openai', { baseUrl: `${cloud.url}/v1`, apiKey: 'sk-test' });
  cloud.seen.length = 0;
  await assert.rejects(gw.chat(ask('ollama/llama3.1:8b')), (e: GatewayError) => e.status === 503 && /has no fallback/.test(e.message));
  assert.equal(cloud.seen.length, 0);
  gw.saveSettings('ollama', { baseUrl: ollama.url });
  ollama.answer = (req, _b, res) => {
    if (!req.url?.endsWith('/chat/completions')) return false;
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'model "nope" not found' } }));
    return true;
  };
  try {
    await assert.rejects(gw.chat(ask('two')), (e: GatewayError) => e.status === 400 && /not found/.test(e.message));
    assert.equal(cloud.seen.length, 0, 'a bad request is not sent to the next target');
  } finally {
    ollama.answer = undefined;
  }
});

test('each provider is held to its network: Ollama (local network) is refused a public address before connecting', async () => {
  const { gw } = setup([LOCAL]);
  gw.saveSettings('ollama', { baseUrl: cloud.url });
  cloud.seen.length = 0;
  await assert.rejects(gw.chat(ask('fraymus-local')), (e: GatewayError) => /outside this provider's network \(lan\)/.test(e.message));
  assert.equal(cloud.seen.length, 0, 'no connection was made');
  // The rules themselves.
  assert.equal(allowed('loopback', 'local'), false);
  assert.equal(allowed('lan', classifyIp('192.168.1.20')), true);
  assert.equal(allowed('lan', classifyIp('8.8.8.8')), false);
  assert.equal(allowed('internet', classifyIp('169.254.169.254')), false, 'cloud metadata is never reachable');
  assert.equal(allowed('lan', classifyIp('fd7a:115c:a1e0::1')), true, 'Tailscale');
  await assert.rejects(safeFetch({ network: 'internet' })('http://169.254.169.254/latest/meta-data/'), /outside this provider's network/);
  await assert.rejects(safeFetch({ network: 'lan' })('file:///etc/passwd'), /Only http and https/);
});

test('a provider that never answers is cut off at the time limit, and the next target is tried', async () => {
  const mixed: ModelRoute = { name: 'slow', localOnly: true, targets: [{ provider: 'ollama', model: 'a' }, { provider: 'openai-compatible', model: 'b' }] };
  const { gw } = setup([mixed], { chatTimeoutMs: 300 });
  const hang = await fake('127.0.0.1', 'hang');
  hang.answer = () => true; // never writes an answer
  gw.saveSettings('ollama', { baseUrl: hang.url });
  gw.saveSettings('openai-compatible', { baseUrl: `${ollama.url}/v1` });
  try {
    const out = await gw.chat(ask('slow'));
    assert.equal(out.provider, 'openai-compatible');
    assert.match(out.attempts[0].error!, /No answer after 0\.3 seconds/);
  } finally {
    hang.server.closeAllConnections();
    await new Promise((r) => hang.server.close(r));
  }
});

test('settings: secrets are never listed, unknown keys and addresses with passwords are refused, missing keys are named', async () => {
  const { gw, store } = setup();
  gw.saveSettings('openai', { apiKey: 'sk-secret' });
  const listed = gw.listProviders().find((p) => p.id === 'openai')!;
  assert.deepEqual(listed.secretsSet, { apiKey: true });
  assert.ok(!JSON.stringify(gw.listProviders()).includes('sk-secret'));
  assert.equal(store.secret('openai', 'apiKey'), 'sk-secret');
  gw.saveSettings('openai', { apiKey: '' });
  assert.equal(store.secret('openai', 'apiKey'), 'sk-secret', '"" leaves a secret as it is');
  gw.saveSettings('openai', { apiKey: null });
  assert.equal(store.secret('openai', 'apiKey'), null);
  assert.throws(() => gw.saveSettings('openai', { nope: 1 }), /has no setting "nope"/);
  assert.throws(() => gw.saveSettings('ollama', { baseUrl: 'http://user:pw@127.0.0.1:11434' }), /must not hold a name or password/);
  assert.throws(() => gw.saveSettings('ollama', { baseUrl: 'ftp://x' }), /must start with http/);
  const h = await gw.health('openai');
  assert.deepEqual([h.ok, h.message], [false, 'Fill in API key first.']);
});

test('unknown models, empty messages and streaming are refused up front', async () => {
  const { gw } = setup([LOCAL]);
  await assert.rejects(gw.chat(ask('nope')), (e: GatewayError) => e.status === 404);
  await assert.rejects(gw.chat({ model: 'fraymus-local', messages: [] }), (e: GatewayError) => e.status === 400);
  await assert.rejects(gw.chat(ask('fraymus-local', { stream: true })), (e: GatewayError) => e.status === 400 && /Streaming/.test(e.message));
});
