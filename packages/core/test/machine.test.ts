// Step 13 in the core: the Machine page (profile, detected GPU, the installer's own view) and the
// context window a model gets here, from the profile and Ollama's answer about the model.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore, type Core } from '../src/index.ts';
import { hashEmbedder } from '../../knowledge/test/helpers.ts';
import { profileFrom, resolveMachine } from '../../machine/src/index.ts';

const PASSWORD = 'correct horse battery staple';
let dir: string;
let core: Core;
let base: string;
let owner: { cookie: string; csrf: string };
let agent: string;
const asked: string[] = [];

// Ollama's answers for a llama-style 8B model (128 KiB of KV cache per token at f16).
const SHOW = {
  model_info: {
    'general.architecture': 'llama', 'llama.context_length': 131072, 'llama.block_count': 32,
    'llama.attention.head_count': 32, 'llama.attention.head_count_kv': 8, 'llama.embedding_length': 4096,
  },
  parameters: 'num_ctx                        32768',
  details: { parameter_size: '8.0B' },
};
const fakeOllama = async (url: string, init?: { body?: string }) => {
  asked.push(url.replace(/^http:\/\/[^/]+/, ''));
  if (url.endsWith('/api/show')) {
    const { model } = JSON.parse(init?.body ?? '{}');
    if (model === 'missing:1b') return new Response('{"error":"not found"}', { status: 404 });
    return Response.json(SHOW);
  }
  if (url.endsWith('/api/tags')) return Response.json({ models: [{ name: 'llama3.1:8b', size: 4.9 * 1024 ** 3 }] });
  return new Response('', { status: 404 });
};

async function call(method: string, path: string, auth: 'owner' | 'agent' | null = 'owner') {
  const headers: Record<string, string> = {};
  if (auth === 'owner') Object.assign(headers, { cookie: owner.cookie, 'x-csrf-token': owner.csrf });
  if (auth === 'agent') headers.authorization = `Bearer ${agent}`;
  const res = await fetch(base + path, { method, headers });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fraymus-core-machine-'));
  const profile = profileFrom({ schema: 'fraymus-machine/1', name: 'mini pc', ollama: { contextLength: 16384 }, context: { overrides: { 'qwen3:14b': 16384 } } });
  const machine = resolveMachine(profile, { devices: [{ vendor: 'amd', name: null, vramMB: 8192, source: 'sysfs' }], nvidiaToolkit: null, rocm: true, amdGfx: 'gfx1103', wsl: false }, '/etc/fraymus/machine.json');
  core = await createCore({
    dataDir: join(dir, 'data'),
    port: 0,
    machine,
    knowledge: { embed: hashEmbedder, ollamaUrl: 'http://127.0.0.1:11434', fetch: fakeOllama as never },
    installer: {
      storageRoot: '/opt/fraymus/storage', network: 'fraymus_apps',
      send: async () => ({ ok: false, status: 'refused', reasons: ['not in this test'], warnings: [] }),
      health: async () => ({ ok: true, machine: { accel: 'amd', notes: [] } }),
    },
  });
  base = (await core.listen()).url;
  const res = await fetch(base + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: PASSWORD }) });
  owner = { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], csrf: (await res.json()).csrf };
  const tok = await fetch(base + '/api/tokens', { method: 'POST', headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf }, body: JSON.stringify({ name: 'maestro' }) });
  agent = (await tok.json()).token;
});

after(async () => {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});

test('the owner sees the profile, the detected card, the ROCm settings and the installer\'s own view', async () => {
  const r = await call('GET', '/api/machine');
  assert.equal(r.status, 200);
  assert.equal(r.body.profile.name, 'mini pc');
  assert.equal(r.body.file, '/etc/fraymus/machine.json');
  assert.equal(r.body.accel, 'amd');
  assert.equal(r.body.hsaOverride, '11.0.0');
  assert.equal(r.body.ollamaEnv.OLLAMA_CONTEXT_LENGTH, '16384');
  assert.equal(r.body.ollamaEnv.HSA_OVERRIDE_GFX_VERSION, '11.0.0');
  assert.deepEqual(r.body.installer, { accel: 'amd', notes: [] });
  assert.equal((await call('GET', '/api/machine', 'agent')).status, 403);
  assert.equal((await call('GET', '/api/machine', null)).status, 401);
});

test('a model\'s context window: measured override, an estimate from the card\'s memory, and no metadata', async () => {
  const measured = await call('GET', '/api/machine/context?model=qwen3:14b', 'agent');
  assert.deepEqual(measured.body, { model: 'qwen3:14b', basis: 'measured', contextWindow: 16384, limitedBy: 'user' });
  // 8 GiB card, 4.9 GiB of weights: ~1.65 GiB left for KV at 128 KiB/token, about 13,000 tokens, snapped to 8192.
  const est = await call('GET', '/api/machine/context?model=llama3.1:8b', 'agent');
  assert.equal(est.body.basis, 'estimate');
  assert.equal(est.body.limitedBy, 'memory');
  assert.equal(est.body.contextWindow, 8192);
  assert.ok(asked.includes('/api/show') && asked.includes('/api/tags'));
  const none = await call('GET', '/api/machine/context?model=missing:1b', 'agent');
  assert.deepEqual(none.body, { model: 'missing:1b', basis: 'no-metadata', contextWindow: 8192, limitedBy: 'default' });
  assert.equal((await call('GET', '/api/machine/context?model=' + encodeURIComponent('a b'), 'agent')).status, 400);
  assert.equal((await call('GET', '/api/machine/context?model=x', null)).status, 401);
});

test('the routes are in the API document', async () => {
  const doc = await call('GET', '/api/openapi.json', 'agent');
  assert.ok(doc.body.paths['/api/machine']);
  assert.ok(doc.body.paths['/api/machine/context']);
});
