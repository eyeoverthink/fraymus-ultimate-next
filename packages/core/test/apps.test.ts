// Step 5: the app catalog from the core's side. The core signs plans and sends them to a real
// Installer (packages/installer) whose Docker is faked, so every check on both sides runs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore, imageBase, type Core } from '../src/index.ts';
import { Installer, type ComposeRunner, type RunResult } from '../../installer/src/index.ts';
import { verifyLog } from '../../receipts/src/index.ts';

const PASSWORD = 'correct horse battery staple';

/** Docker as far as the installer can tell: images, whether each project is up, networks. */
class FakeDocker implements ComposeRunner {
  crashing = new Set<string>();
  running = new Map<string, { image: string; state: string }>();
  networks = new Set<string>();
  gate: Promise<void> | null = null;
  async run(args: string[]): Promise<RunResult> {
    const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' });
    if (args[0] === 'network') {
      if (args[1] === 'inspect') return this.networks.has(args.at(-1)!) ? ok() : { code: 1, stdout: '', stderr: 'no such network' };
      this.networks.add(args.at(-1)!);
      return ok();
    }
    const project = args[args.indexOf('-p') + 1];
    const file = args[args.indexOf('-f') + 1];
    const verb = args[args.indexOf('-f') + 2];
    const c = JSON.parse(readFileSync(file, 'utf8'));
    const id = Object.keys(c.services).find((k) => !k.endsWith('-prepare'))!;
    const image = c.services[id].image as string;
    if (verb === 'up') {
      if (this.gate) await this.gate;
      this.running.set(project, { image, state: this.crashing.has(image) ? 'exited' : 'running' });
    }
    if (verb === 'ps') {
      const r = this.running.get(project);
      return ok(r ? JSON.stringify({ Service: id, State: r.state, Health: '' }) : '');
    }
    if (verb === 'stop') this.running.get(project)!.state = 'exited';
    if (verb === 'start') this.running.get(project)!.state = 'running';
    if (verb === 'down') this.running.delete(project);
    return ok();
  }
}

let dir: string;
let stateDir: string;
let core: Core;
let base: string;
let docker: FakeDocker;
let installer: Installer;
let owner: { cookie: string; csrf: string };
const STORAGE = '/opt/fraymus/storage';

async function call(method: string, path: string, opts: { body?: unknown; auth?: { cookie: string; csrf: string } | null; bearer?: string } = {}) {
  const auth = opts.auth === undefined ? owner : opts.auth;
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (auth) Object.assign(headers, { cookie: auth.cookie, 'x-csrf-token': auth.csrf });
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  const res = await fetch(base + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

/** Starts a job and waits for it to end. */
async function run(method: string, path: string, body?: unknown) {
  const res = await call(method, path, { body });
  assert.equal(res.status, 202, `${path}: ${JSON.stringify(res.body)}`);
  assert.equal(res.headers.get('location'), `/api/jobs/${res.body.id}`);
  return core.state.apps.wait(res.body.id);
}

const installed = async () => Object.fromEntries((await call('GET', '/api/installed')).body.map((r: { appId: string }) => [r.appId, r]));

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fraymus-core-apps-'));
  stateDir = mkdtempSync(join(tmpdir(), 'fraymus-installer-'));
  docker = new FakeDocker();
  core = await createCore({
    dataDir: dir, port: 0,
    installer: {
      storageRoot: STORAGE,
      network: 'fraymus_apps',
      send: (signed) => installer.execute(signed),
    },
  });
  installer = new Installer({ trustedPublicKey: core.state.chain.signer.publicKey, stateDir, runner: docker, reservedPorts: [8380], sleep: async () => {} });
  base = (await core.listen()).url;
  const res = await fetch(base + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: PASSWORD }) });
  owner = { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], csrf: (await res.json()).csrf };
});

after(async () => {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
});

test('the catalog: 18 apps, 4 stacks with 14 members, nothing installed yet', async () => {
  assert.equal((await call('GET', '/api/apps')).body.length, 18);
  const stacks = (await call('GET', '/api/stacks')).body;
  assert.deepEqual(stacks.map((s: { id: string }) => s.id), ['media', 'spine', 'supply', 'train']);
  assert.equal(stacks.flatMap((s: { members: unknown[] }) => s.members).length, 14);
  assert.deepEqual((await call('GET', '/api/installed')).body, []);
});

test('only the owner may install: a guest and an agent token are refused', async () => {
  await call('POST', '/api/users', { body: { username: 'guest1', password: PASSWORD } });
  const g = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'guest1', password: PASSWORD }) });
  const guest = { cookie: (g.headers.get('set-cookie') ?? '').split(';')[0], csrf: (await g.json()).csrf };
  assert.equal((await call('POST', '/api/apps/nomad_kiwix_server/install', { body: {}, auth: guest })).status, 403);
  const token = (await call('POST', '/api/tokens', { body: { name: 'agent' } })).body.token;
  assert.equal((await call('POST', '/api/apps/nomad_kiwix_server/install', { body: {}, auth: null, bearer: token })).status, 403);
  assert.equal((await call('POST', '/api/apps/nomad_kiwix_server/install', { body: {}, auth: { ...owner, csrf: 'wrong' } })).status, 403);
});

test('preflight names what installs first and what the guard says', async () => {
  const p = (await call('GET', '/api/apps/nomad_ollama/preflight')).body;
  assert.deepEqual(p.installsFirst, ['nomad_qdrant']);
  assert.deepEqual(p.apps.map((a: { appId: string }) => a.appId), ['nomad_qdrant', 'nomad_ollama']);
  assert.ok(p.apps.every((a: { blocked: string[] }) => a.blocked.length === 0));
});

test('install puts the dependency in first (Qdrant before Ollama), each with its own plan and receipt', async () => {
  const job = await run('POST', '/api/apps/nomad_ollama/install', {});
  assert.equal(job.state, 'done', JSON.stringify(job.steps));
  assert.deepEqual(job.steps.map((s) => [s.appId, s.action, s.status]), [['nomad_qdrant', 'install', 'done'], ['nomad_ollama', 'install', 'done']]);
  const rows = await installed();
  assert.equal(rows.nomad_qdrant.status, 'running');
  assert.equal(rows.nomad_ollama.image, 'ollama/ollama:0.33.3');
  assert.equal(rows.nomad_qdrant.updateAvailable, false);
  assert.equal((await run('POST', '/api/apps/nomad_kiwix_server/install', {})).state, 'done');
  // Kiwix's prepare step reached the installer's compose file.
  const compose = JSON.parse(readFileSync(installer.composeFile('nomad_kiwix_server'), 'utf8'));
  assert.ok(compose.services['nomad_kiwix_server-prepare']);
  assert.equal((await call('POST', '/api/apps/nomad_kiwix_server/install', { body: {} })).status, 409);
});

test('uninstalling an app another app depends on is refused', async () => {
  const r = await call('POST', '/api/apps/nomad_qdrant/uninstall', { body: {} });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /nomad_ollama depends on nomad_qdrant/);
});

test('update to another tag, then roll back, then forward again', async () => {
  const up = await run('POST', '/api/apps/nomad_kiwix_server/update', { tag: '3.8.2' });
  assert.equal(up.state, 'done', JSON.stringify(up.steps));
  let rows = await installed();
  assert.equal(rows.nomad_kiwix_server.image, 'ghcr.io/kiwix/kiwix-serve:3.8.2');
  assert.equal(rows.nomad_kiwix_server.previousImage, 'ghcr.io/kiwix/kiwix-serve:3.8.1');
  assert.equal(rows.nomad_kiwix_server.updateAvailable, true, 'the catalog has 3.8.1');
  assert.equal(docker.running.get('fraymus-app-nomad_kiwix_server')!.image, 'ghcr.io/kiwix/kiwix-serve:3.8.2');

  const back = await run('POST', '/api/apps/nomad_kiwix_server/rollback');
  assert.equal(back.state, 'done');
  rows = await installed();
  assert.equal(rows.nomad_kiwix_server.image, 'ghcr.io/kiwix/kiwix-serve:3.8.1');
  assert.equal(rows.nomad_kiwix_server.previousImage, 'ghcr.io/kiwix/kiwix-serve:3.8.2');
  assert.equal(docker.running.get('fraymus-app-nomad_kiwix_server')!.image, 'ghcr.io/kiwix/kiwix-serve:3.8.1');

  assert.equal((await call('POST', '/api/apps/nomad_kiwix_server/update', { body: {} })).status, 409, 'already on the catalog version');
  assert.equal((await call('POST', '/api/apps/nomad_kiwix_server/update', { body: { tag: 'bad tag!' } })).status, 400);
});

test('an update that does not stay up is rolled back and the core keeps the old version on record', async () => {
  docker.crashing.add('ghcr.io/kiwix/kiwix-serve:4.0.0');
  const job = await run('POST', '/api/apps/nomad_kiwix_server/update', { tag: '4.0.0' });
  assert.equal(job.state, 'failed');
  assert.equal(job.steps[0].rolledBack, true);
  assert.match(job.steps[0].reasons.join(' '), /Rolled back to ghcr\.io\/kiwix\/kiwix-serve:3\.8\.1/);
  const rows = await installed();
  assert.equal(rows.nomad_kiwix_server.image, 'ghcr.io/kiwix/kiwix-serve:3.8.1');
  assert.equal(docker.running.get('fraymus-app-nomad_kiwix_server')!.state, 'running');
});

test('one operation per app at a time', async () => {
  let open!: () => void;
  docker.gate = new Promise((r) => (open = r));
  const first = await call('POST', '/api/apps/nomad_cyberchef/install', { body: {} });
  assert.equal(first.status, 202);
  const second = await call('POST', '/api/apps/nomad_cyberchef/install', { body: {} });
  assert.equal(second.status, 409);
  assert.match(second.body.error, /operation in progress/);
  open();
  docker.gate = null;
  assert.equal((await core.state.apps.wait(first.body.id)).state, 'done');
});

test('stop and start, then uninstall keeps nothing installed but the data', async () => {
  assert.equal((await run('POST', '/api/apps/nomad_cyberchef/stop')).state, 'done');
  assert.equal((await installed()).nomad_cyberchef.status, 'stopped');
  assert.equal((await run('POST', '/api/apps/nomad_cyberchef/start')).state, 'done');
  assert.equal((await installed()).nomad_cyberchef.status, 'running');
  assert.equal((await run('POST', '/api/apps/nomad_cyberchef/uninstall')).state, 'done');
  assert.equal((await installed()).nomad_cyberchef, undefined);
  assert.equal(installer.isInstalled('nomad_cyberchef'), false);
});

test('a generated secret (Homebox pepper) is made once, reaches the app, and is never shown or put in a receipt', async () => {
  const job = await run('POST', '/api/apps/nomad_homebox/install', {});
  assert.equal(job.state, 'done', JSON.stringify(job.steps));
  const env = JSON.parse(readFileSync(installer.composeFile('nomad_homebox'), 'utf8')).services.nomad_homebox.environment;
  const pepper = env.HBOX_AUTH_API_KEY_PEPPER as string;
  assert.ok(pepper.length >= 32 && !pepper.includes('secret:'));
  const listed = (await call('GET', '/api/secrets')).body.find((s: { name: string }) => s.name === 'HBOX_AUTH_API_KEY_PEPPER');
  assert.deepEqual([listed.scope, listed.set, listed.generate], ['nomad_homebox', true, true]);
  assert.ok(!JSON.stringify((await call('GET', '/api/secrets')).body).includes(pepper));
  assert.ok(!readFileSync(core.state.chain.log.file, 'utf8').includes(pepper));
  assert.ok(!JSON.stringify(job).includes(pepper));
});

test('a stack needs its owner secrets set first; then every member installs in order, on its own network, with shared secrets', async () => {
  const missing = await call('POST', '/api/stacks/train/install', { body: { force: true } });
  assert.equal(missing.status, 409);
  assert.match(missing.body.error, /train\/CLOUDFLARE_TUNNEL_TOKEN/);
  assert.equal((await call('PUT', '/api/secrets/train/NOPE', { body: { value: 'x' } })).status, 404);
  assert.equal((await call('PUT', '/api/secrets/train/CLOUDFLARE_TUNNEL_TOKEN', { body: { value: 'tunnel-token-from-cloudflare' } })).status, 200);

  // The spine's moving tags are warnings: refused without force, installed with it.
  const refused = await call('POST', '/api/stacks/spine/install', { body: {} });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /force: true.*fraymus-crawl4ai: .*moving tag/);
  assert.equal((await installed())['fraymus-pgvector'], undefined, 'nothing was installed');
  const job = await run('POST', '/api/stacks/spine/install', { force: true });
  assert.equal(job.state, 'done', JSON.stringify(job.steps.map((s) => s.reasons)));
  assert.deepEqual(job.steps.map((s) => s.appId), ['fraymus-pgvector', 'fraymus-litellm', 'fraymus-crawl4ai', 'fraymus-browserless', 'fraymus-memory']);
  assert.ok(docker.networks.has('fraymus-stack-spine'));
  const env = (id: string) => JSON.parse(readFileSync(installer.composeFile(id), 'utf8')).services[id].environment as Record<string, string>;
  const pw = env('fraymus-pgvector').POSTGRES_PASSWORD;
  assert.ok(pw.length >= 32);
  assert.equal(env('fraymus-litellm').DATABASE_URL, `postgresql://fraymus:${pw}@fraymus-pgvector:5432/litellm`);
  assert.equal(env('fraymus-memory').HINDSIGHT_API_LLM_API_KEY, env('fraymus-litellm').LITELLM_MASTER_KEY);
  assert.equal(env('fraymus-litellm').GEMINI_API_KEY, '', 'an optional secret left unset is empty');

  assert.equal((await run('POST', '/api/stacks/train/install', { force: true })).state, 'done');
  assert.equal(env('fraymus-cloudflared').TUNNEL_TOKEN, 'tunnel-token-from-cloudflare');
  assert.equal((await call('POST', '/api/stacks/train/install', { body: { force: true } })).status, 409, 'all installed');
});

test('every action left a receipt, the chain verifies, and no secret value is in it', async () => {
  const log = readFileSync(core.state.chain.log.file, 'utf8');
  const v = await verifyLog(log, core.state.chain.signer.publicKey);
  assert.ok(v.ok, v.reason);
  const types = new Set(v.records.map((r) => r.type));
  for (const t of ['INSTALL', 'UPDATE', 'START', 'STOP', 'UNINSTALL', 'ACCESS']) assert.ok(types.has(t as never), t);
  assert.ok(v.records.some((r) => r.type === 'UPDATE' && /rolled back/.test(r.what)));
  assert.ok(!log.includes('tunnel-token-from-cloudflare'));
  const jobs = (await call('GET', '/api/jobs')).body;
  assert.ok(jobs.length >= 10);
  assert.equal((await call('GET', `/api/jobs/${jobs[0].id}`)).body.id, jobs[0].id);
});

test('imageBase strips a tag or digest, not a registry port', () => {
  assert.equal(imageBase('ghcr.io/kiwix/kiwix-serve:3.8.1'), 'ghcr.io/kiwix/kiwix-serve');
  assert.equal(imageBase('localhost:5000/app:1.0'), 'localhost:5000/app');
  assert.equal(imageBase('localhost:5000/app'), 'localhost:5000/app');
  assert.equal(imageBase('pgvector/pgvector:pg16@sha256:' + 'a'.repeat(64)), 'pgvector/pgvector');
});

test('without an installer, the catalog is read-only', async () => {
  const d = mkdtempSync(join(tmpdir(), 'fraymus-core-noinst-'));
  const c = await createCore({ dataDir: d, port: 0 });
  try {
    const url = (await c.listen()).url;
    const res = await fetch(url + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: PASSWORD }) });
    const auth = { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], 'x-csrf-token': (await res.json()).csrf };
    const r = await fetch(url + '/api/apps/nomad_kiwix_server/install', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 503);
  } finally {
    await c.close();
    rmSync(d, { recursive: true, force: true });
  }
});

