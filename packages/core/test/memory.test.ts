// Step 10 in the core: Hindsight's retain -> recall end to end through the owner routes and the
// agent runtime, secrets refused before they reach Hindsight, MEMORY receipts without text, and
// flygnn's tools behind the core (with a real flygnn when FLYGNN_DIR points at a checkout).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore, type Core } from '../src/index.ts';
import { verifyLog } from '../../receipts/src/index.ts';
import { hashEmbedder } from '../../knowledge/test/helpers.ts';
import { fakeFlygnn, fakeHindsight, type FakeHindsight } from '../../memory/test/fake_hindsight.ts';
import { checkFlygnn, verifyMemory } from '../../memory/src/index.ts';

const PASSWORD = 'correct horse battery staple';
let dir: string;
let core: Core;
let base: string;
let owner: { cookie: string; csrf: string };
let agent: string;
let hs: FakeHindsight;
let fly: Awaited<ReturnType<typeof fakeFlygnn>>;

async function call(method: string, path: string, opts: { body?: unknown; auth?: 'owner' | 'agent' | null; base?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if ((opts.auth === undefined ? 'owner' : opts.auth) === 'owner') Object.assign(headers, { cookie: owner.cookie, 'x-csrf-token': owner.csrf });
  if (opts.auth === 'agent') headers.authorization = `Bearer ${agent}`;
  const res = await fetch((opts.base ?? base) + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function until(pid: string, id: string, status: string) {
  for (let i = 0; i < 200; i++) {
    const j = await call('GET', `/api/agent/projects/${pid}/jobs/${id}`);
    if (j.body.status === status) return j.body;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`job never reached ${status}`);
}

const receipts = () => readFileSync(core.state.chain.log.file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

before(async () => {
  hs = await fakeHindsight();
  fly = await fakeFlygnn();
  dir = mkdtempSync(join(tmpdir(), 'fraymus-core-memory-'));
  core = await createCore({
    dataDir: join(dir, 'data'),
    port: 0,
    knowledge: { embed: hashEmbedder },
    memory: { hindsightUrl: hs.url, hindsightApiKey: hs.key, flygnnUrl: fly.url, fetch: (u, i) => fetch(u, i) },
  });
  base = (await core.listen()).url;
  const res = await fetch(base + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: PASSWORD }) });
  owner = { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], csrf: (await res.json()).csrf };
  agent = (await call('POST', '/api/tokens', { body: { name: 'maestro' } })).body.token;
});

after(async () => {
  await core.close();
  await hs.close();
  await fly.close();
  rmSync(dir, { recursive: true, force: true });
});

test('the owner retains, an agent token recalls and reflects; the receipt carries no text', async () => {
  const status = await call('GET', '/api/memory');
  assert.deepEqual(status.body.hindsight, { configured: true, healthy: true, bank: 'fraymus' });
  assert.equal(status.body.flygnn.healthy, true);

  const r = await call('POST', '/api/memory/retain', { body: { content: 'Vaughn prefers PRs per author.', context: 'step 10 test', tags: ['project:fraymus'] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await call('POST', '/api/memory/retain', { auth: 'agent', body: { content: 'x' } })).status, 403);
  const rec = await call('POST', '/api/memory/recall', { auth: 'agent', body: { query: 'How does Vaughn like PRs?' } });
  assert.equal(rec.status, 200);
  assert.equal(rec.body.results[0].text, 'Vaughn prefers PRs per author.');
  assert.match((await call('POST', '/api/memory/reflect', { auth: 'agent', body: { query: 'PRs' } })).body.text, /per author/);
  assert.equal((await call('POST', '/api/memory/recall', { auth: null, body: { query: 'x' } })).status, 401);

  const mem = receipts().filter((x) => x.type === 'MEMORY');
  assert.equal(mem.length, 1);
  assert.match(mem[0].what, /^memory retained in bank fraymus \(sha256 [0-9a-f]{16}, 1 tags\)$/);
  assert.equal(JSON.stringify(receipts()).includes('per author'), false);
});

test('a secret is refused before it reaches Hindsight, including one of the box\'s own', async () => {
  const before = hs.seen.length;
  const r = await call('POST', '/api/memory/retain', { body: { content: 'deploy key sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345' } });
  assert.equal(r.status, 422);
  assert.match(r.body.error, /API key/);
  const own = await call('POST', '/api/memory/retain', { body: { content: `note ${hs.key} for later` } });
  assert.equal(own.status, 422);
  assert.match(own.body.error, /own secrets/);
  const tagged = await call('POST', '/api/memory/retain', { body: { content: 'fine', tags: ['password=supersecret1'] } });
  assert.equal(tagged.status, 422);
  assert.equal(hs.seen.length, before, 'nothing reached Hindsight');
});

test('verify.sh port through the box: health, the key enforced, retain then recall', async () => {
  const v = await verifyMemory({ url: hs.url, apiKey: hs.key });
  assert.equal(v.ok, true, JSON.stringify(v.lines));
});

test('agent jobs: recall runs, retain waits for the owner, then stores and leaves a receipt', async () => {
  const tools = (await call('GET', '/api/agent/tools')).body;
  const rule = (n: string) => tools.tools.find((t: { name: string }) => t.name === n).rules.duet;
  assert.equal(rule('memory_recall').supervised, 'allow');
  assert.equal(rule('memory_retain').supervised, 'ask');
  assert.equal(rule('flygnn_learn').supervised, 'ask');
  assert.equal(rule('flygnn_associate').plan, 'deny');

  const pid = (await call('POST', '/api/agent/projects', { body: { title: 'Memory', budget: 10 } })).body.id;
  const q = await call('POST', `/api/agent/projects/${pid}/jobs`, { body: { tool: 'memory_recall', args: { query: 'Vaughn PRs' } } });
  assert.equal(q.status, 200, JSON.stringify(q.body));
  const done = await until(pid, q.body.id, 'done');
  assert.match(done.steps[0].result.content, /Vaughn prefers PRs per author/);

  const w = await call('POST', `/api/agent/projects/${pid}/jobs`, { body: { tool: 'memory_retain', args: { content: 'Step 10 passed in the box.', tags: ['agent:duet'] } } });
  const held = await until(pid, w.body.id, 'approval');
  assert.equal(held.steps[0].reason, 'stores a memory every agent on this box will read');
  assert.equal(hs.banks.get('fraymus')!.some((m) => m.text === 'Step 10 passed in the box.'), false);
  await call('POST', `/api/agent/projects/${pid}/jobs/${held.id}/decide`, { body: { step: held.steps[0].id, approve: true } });
  await until(pid, held.id, 'done');
  assert.equal(hs.banks.get('fraymus')!.some((m) => m.text === 'Step 10 passed in the box.'), true);
  assert.equal(receipts().filter((x) => x.type === 'MEMORY' && x.who === 'agent runtime').length, 1);

  const bad = await call('POST', `/api/agent/projects/${pid}/jobs`, { body: { tool: 'memory_retain', args: { content: 'token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' } } });
  const held2 = await until(pid, bad.body.id, 'approval');
  await call('POST', `/api/agent/projects/${pid}/jobs/${held2.id}/decide`, { body: { step: held2.steps[0].id, approve: true } });
  const after = await until(pid, held2.id, 'failed').catch(() => until(pid, held2.id, 'done'));
  assert.match(after.steps[0].result.content, /GitHub token/);
  assert.equal(hs.banks.get('fraymus')!.some((m) => m.text.includes('ghp_')), false);
});

test('flygnn behind the core: agents read, only the owner writes, writes leave a receipt', async () => {
  const a = await call('POST', '/api/flygnn/associate', { auth: 'agent', body: { word: 'rain' } });
  assert.equal(a.status, 200);
  assert.equal(a.body.result.ranking[0].word, 'umbrella');
  assert.equal((await call('POST', '/api/flygnn/associate', { auth: 'agent', body: { word: 'snow' } })).status, 404);
  assert.equal((await call('POST', '/api/flygnn/observe', { auth: 'agent', body: { from: 'rain', to: 'wet' } })).status, 403);
  assert.equal((await call('POST', '/api/flygnn/delete', { body: {} })).status, 404);
  assert.equal((await call('POST', '/api/flygnn/observe', { body: { from: 'rain', to: 'wet' } })).status, 200);
  assert.deepEqual(fly.writes, [{ tool: 'observe', args: { from: 'rain', to: 'wet' } }]);
  assert.ok(receipts().some((x) => x.type === 'MEMORY' && /^flygnn observe \(args sha256 [0-9a-f]{16}\)$/.test(x.what)));
  assert.equal((await verifyLog(readFileSync(core.state.chain.log.file, 'utf8'), core.state.chain.signer.publicKey)).ok, true);
});

test('without Hindsight or flygnn the routes say so and the runtime offers no memory tools', async () => {
  const bare = await createCore({ dataDir: join(dir, 'bare'), port: 0, knowledge: { embed: hashEmbedder } });
  try {
    const url = (await bare.listen()).url;
    const res = await fetch(url + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: PASSWORD }) });
    const o = { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], csrf: (await res.json()).csrf };
    const h = { cookie: o.cookie, 'x-csrf-token': o.csrf, 'content-type': 'application/json' };
    const st = await (await fetch(url + '/api/memory', { headers: h })).json();
    assert.deepEqual(st, { hindsight: { configured: false }, flygnn: { configured: false } });
    const r = await fetch(url + '/api/memory/retain', { method: 'POST', headers: h, body: JSON.stringify({ content: 'x' }) });
    assert.equal(r.status, 503);
    const tools = await (await fetch(url + '/api/agent/tools', { headers: h })).json();
    assert.equal(tools.tools.some((t: { name: string }) => t.name.startsWith('memory_') || t.name.startsWith('flygnn_')), false);
  } finally {
    await bare.close();
  }
});

// realpath: flygnn's server only starts when argv[1] is its own path, not a link to it
const FLYGNN_DIR = process.env.FLYGNN_DIR ? realpathSync(process.env.FLYGNN_DIR) : undefined;
test('metrics:serve checks against a real flygnn service, through the core', { skip: !FLYGNN_DIR && 'set FLYGNN_DIR to a flygnn checkout' }, async () => {
  const state = join(dir, 'flygnn-state.json');
  const proc: ChildProcess = spawn(process.execPath, [join(FLYGNN_DIR!, 'src/server.js'), '--http', '0', '--state', state, '--seed', '42'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const port = await new Promise<number>((resolve, reject) => {
    let buf = '';
    proc.stdout!.on('data', (d) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl >= 0) resolve(JSON.parse(buf.slice(0, nl)).listening.port);
    });
    proc.on('exit', (c) => reject(new Error(`flygnn exited ${c}`)));
  });
  const real = await createCore({ dataDir: join(dir, 'real'), port: 0, knowledge: { embed: hashEmbedder }, memory: { flygnnUrl: `http://127.0.0.1:${port}`, fetch: (u, i) => fetch(u, i) } });
  try {
    const url = (await real.listen()).url;
    const res = await fetch(url + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: PASSWORD }) });
    const h = { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], 'x-csrf-token': (await res.json()).csrf, 'content-type': 'application/json' };
    const via = async (tool: string, args: Record<string, unknown> = {}) => {
      const r = await fetch(`${url}/api/flygnn/${tool}`, { method: 'POST', headers: h, body: JSON.stringify(args) });
      const b = (await r.json()) as { result?: unknown; error?: string };
      return { status: r.status, result: b.result, error: b.error };
    };
    const direct = async (tool: string, args: Record<string, unknown> = {}) => {
      const r = await fetch(`http://127.0.0.1:${port}/call/${tool}`, { method: 'POST', body: JSON.stringify(args) });
      return { status: r.status, ...((await r.json()) as { result?: unknown; error?: string }) };
    };
    const tools = async () => {
      const r = await fetch(url + '/api/memory', { headers: h });
      const b = (await r.json()) as { flygnn: { tools?: string[] } };
      return { status: r.status, names: b.flygnn.tools ?? [] };
    };
    const out = await checkFlygnn({ call: via, direct, tools, flygnnDir: FLYGNN_DIR, freshSeed: 42, writes: true });
    for (const l of out.lines) console.log(`  ${l.ok ? 'pass' : 'FAIL'}  ${l.check}  ${l.detail}`);
    assert.equal(out.ok, true);
  } finally {
    await real.close();
    proc.kill('SIGTERM');
    await new Promise((r) => proc.on('exit', r));
  }
});

test('the flygnn app manifest passes the schema and the installer guard, and has no host port', async () => {
  const { validate } = await import('../../contracts/src/validate.ts');
  const { evaluateManifest, manifestToCompose } = await import('../../installer/src/index.ts');
  const m = JSON.parse(readFileSync(new URL('../../../deploy/flygnn/manifest.json', import.meta.url), 'utf8'));
  assert.deepEqual(validate('app', m).errors, []);
  assert.deepEqual(evaluateManifest(m, { storageRoot: '/opt/fraymus/storage' }).blocked, []);
  const c = manifestToCompose(m, { storageRoot: '/opt/fraymus/storage', network: 'fraymus_apps', planId: 'p1' }) as any;
  const svc = c.services.fraymus_flygnn;
  assert.equal(svc.ports, undefined);
  assert.deepEqual(svc.volumes, ['/opt/fraymus/storage/flygnn:/data']);
  // From your own repo, so it can't install without a gate PASS: the core lists it as needing one.
  assert.match(m.sourceRepo, /github\.com\/eyeoverthink\//);
});
