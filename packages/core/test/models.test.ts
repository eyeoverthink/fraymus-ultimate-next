// Step 7 in the core: /v1/chat/completions and /v1/models for agents, provider settings and
// routes for the owner, and a MODEL_RECEIPT for every call that holds no message text.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore, type Core } from '../src/index.ts';
import { classifyIp } from '../../gateway/src/index.ts';
import { verifyLog } from '../../receipts/src/index.ts';

const PASSWORD = 'correct horse battery staple';
let dir: string;
let core: Core;
let base: string;
let owner: { cookie: string; csrf: string };
let agent: string;
let ollama: Server;
let ollamaUrl: string;
let cloud: Server;
let cloudUrl: string;
let cloudHits = 0;
let closedUrl: string;

function fakeServer(host: string, onHit: () => void, who: string): Promise<{ server: Server; url: string }> {
  const server = createServer(async (req, res) => {
    onHit();
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/api/version') return res.end(JSON.stringify({ version: '0.33.3' }));
    res.end(JSON.stringify({ object: 'chat.completion', model: body?.model, choices: [{ index: 0, message: { role: 'assistant', content: `secret answer from ${who}` } }], usage: { prompt_tokens: 7, completion_tokens: 4 } }));
  });
  return new Promise((r) => server.listen(0, host, () => r({ server, url: `http://${host}:${(server.address() as { port: number }).port}` })));
}

async function call(method: string, path: string, opts: { body?: unknown; auth?: 'owner' | 'agent' | null } = {}) {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if ((opts.auth === undefined ? 'owner' : opts.auth) === 'owner') Object.assign(headers, { cookie: owner.cookie, 'x-csrf-token': owner.csrf });
  if (opts.auth === 'agent') headers.authorization = `Bearer ${agent}`;
  const res = await fetch(base + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  ({ server: ollama, url: ollamaUrl } = await fakeServer('127.0.0.1', () => undefined, 'ollama'));
  ({ server: cloud, url: cloudUrl } = await fakeServer('127.0.0.2', () => cloudHits++, 'cloud'));
  const gone = await fakeServer('127.0.0.1', () => undefined, 'gone');
  closedUrl = gone.url;
  await new Promise((r) => gone.server.close(r));
  dir = mkdtempSync(join(tmpdir(), 'fraymus-core-models-'));
  core = await createCore({ dataDir: dir, port: 0, gatewayClassify: (ip) => (ip === '127.0.0.2' ? 'public' : classifyIp(ip)) });
  base = (await core.listen()).url;
  const res = await fetch(base + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: PASSWORD }) });
  owner = { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], csrf: (await res.json()).csrf };
  agent = (await call('POST', '/api/tokens', { body: { name: 'maestro' } })).body.token;
});

after(async () => {
  await core.close();
  for (const s of [ollama, cloud]) await new Promise((r) => s.close(r));
  rmSync(dir, { recursive: true, force: true });
});

test('a fresh core has one route, fraymus-local, local-only on Ollama', async () => {
  const r = await call('GET', '/v1/models', { auth: 'agent' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.map((m: { id: string; local_only: boolean }) => [m.id, m.local_only]), [['fraymus-local', true]]);
  assert.equal((await call('GET', '/v1/models', { auth: null })).status, 401);
});

test('an agent token chats through the one endpoint; the receipt names the route and tokens but holds no message text', async () => {
  assert.equal((await call('PUT', '/api/providers/ollama/settings', { body: { values: { baseUrl: ollamaUrl } } })).status, 200);
  const r = await call('POST', '/v1/chat/completions', { auth: 'agent', body: { model: 'fraymus-local', messages: [{ role: 'user', content: 'my private question' }] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.choices[0].message.content, 'secret answer from ollama');
  assert.equal(r.body.x_fraymus.provider, 'ollama');
  const log = readFileSync(core.state.chain.log.file, 'utf8');
  assert.match(log, /chat via fraymus-local → ollama\/llama3\.1:8b ok in \d+ ms; tokens 7\+4/);
  assert.ok(!log.includes('my private question') && !log.includes('secret answer'));
});

test('a large conversation fits (up to 1 MB); other routes keep the 64 KB limit', async () => {
  const big = 'x'.repeat(200_000);
  const r = await call('POST', '/v1/chat/completions', { auth: 'agent', body: { model: 'fraymus-local', messages: [{ role: 'user', content: big }] } });
  assert.equal(r.status, 200);
  assert.equal((await call('POST', '/api/tokens', { body: { name: big } })).status, 413);
});

test('with Ollama stopped, fraymus-local answers 503 in the OpenAI error shape, and the cloud gets nothing even with a key set', async () => {
  await call('PUT', '/api/providers/openai/settings', { body: { values: { baseUrl: `${cloudUrl}/v1`, apiKey: 'sk-from-vaughn' } } });
  await call('PUT', '/api/providers/ollama/settings', { body: { values: { baseUrl: closedUrl } } });
  cloudHits = 0;
  const r = await call('POST', '/v1/chat/completions', { auth: 'agent', body: { model: 'fraymus-local', messages: [{ role: 'user', content: 'hi' }] } });
  assert.equal(r.status, 503);
  assert.equal(r.body.error.type, 'provider_unavailable');
  assert.match(r.body.error.message, /local-only, so nothing was sent anywhere else/);
  assert.equal(cloudHits, 0);
  assert.match(readFileSync(core.state.chain.log.file, 'utf8'), /chat for fraymus-local failed \(provider_unavailable\) after ollama/);
});

test('the owner cannot save a local-only route with a cloud provider in it; a route that may leave the network can use the cloud', async () => {
  const bad = await call('PUT', '/api/model-routes/fraymus-local', { body: { localOnly: true, targets: [{ provider: 'ollama', model: 'llama3.1:8b' }, { provider: 'openai', model: 'gpt-4o-mini' }] } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /local-only route cannot use it/);
  const ok = await call('PUT', '/api/model-routes/fraymus-any', { body: { localOnly: false, targets: [{ provider: 'ollama', model: 'llama3.1:8b' }, { provider: 'openai', model: 'gpt-4o-mini' }] } });
  assert.equal(ok.status, 200);
  cloudHits = 0;
  const r = await call('POST', '/v1/chat/completions', { auth: 'agent', body: { model: 'fraymus-any', messages: [{ role: 'user', content: 'hi' }] } });
  assert.equal(r.status, 200);
  assert.equal(r.body.x_fraymus.provider, 'openai');
  assert.equal(cloudHits, 1);
  assert.equal((await call('DELETE', '/api/model-routes/fraymus-any')).status, 200);
});

test('provider settings: the owner sees which secrets are set, never their values, and an agent cannot change them', async () => {
  const r = await call('GET', '/api/providers');
  const openai = r.body.providers.find((p: { id: string }) => p.id === 'openai');
  assert.deepEqual(openai.secretsSet, { apiKey: true });
  assert.ok(!JSON.stringify(r.body).includes('sk-from-vaughn'));
  assert.ok(!readFileSync(core.state.chain.log.file, 'utf8').includes('sk-from-vaughn'));
  assert.equal((await call('PUT', '/api/providers/openai/settings', { auth: 'agent', body: { values: { apiKey: 'x' } } })).status, 403);
  assert.equal((await call('PUT', '/api/providers/openai/settings', { body: { values: { nope: 1 } } })).status, 400);
  assert.equal((await call('GET', '/api/providers/nope/health')).status, 404);
  const v = await verifyLog(readFileSync(core.state.chain.log.file, 'utf8'), core.state.chain.signer.publicKey);
  assert.ok(v.ok);
});
