import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { AppManifest, SignedPlan } from '../../contracts/src/types.ts';
import { createSigner } from '../../receipts/src/index.ts';
import {
  evaluateBindMounts, evaluateImageReference, evaluateManifest, manifestToCompose, projectName, signPlan,
  Installer, DockerCli, composeArgs, createInstallerServer, listenOnSocket, sendPlan, MAX_PLAN_LIFETIME_MS,
  type ComposeRunner, type RunResult,
} from '../src/index.ts';

const catalogDir = fileURLToPath(new URL('../../../catalog/apps', import.meta.url));
const deployCompose = fileURLToPath(new URL('../../../deploy/compose.yml', import.meta.url));
const catalog: AppManifest[] = readdirSync(catalogDir).sort().map((f) => JSON.parse(readFileSync(join(catalogDir, f), 'utf8')));
const kiwix = catalog.find((a) => a.id === 'nomad_kiwix_server')!;
const ROOT = '/opt/project-nomad/storage';
const STORAGE = '/opt/fraymus/storage';

const hasCompose = (() => {
  try {
    execFileSync('docker', ['compose', 'version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

// ── The ported custom_app_guard tests (same cases, storage root passed in) ────────────────────

test('guard: hard-blocks the Docker socket', () => {
  assert.equal(evaluateBindMounts([{ host_path: '/var/run/docker.sock', container_path: '/var/run/docker.sock' }], ROOT).blocked.length, 1);
});
test('guard: hard-blocks core system directories', () => {
  for (const dir of ['/etc', '/proc/foo', '/sys', '/boot', '/dev/sda']) {
    assert.equal(evaluateBindMounts([{ host_path: dir, container_path: '/data' }], ROOT).blocked.length, 1, dir);
  }
});
test('guard: hard-blocks mounting at or above the install tree', () => {
  for (const dir of ['/', '/opt', '/opt/project-nomad']) {
    assert.equal(evaluateBindMounts([{ host_path: dir, container_path: '/data' }], ROOT).blocked.length, 1, dir);
  }
});
test('guard: allows paths under the storage root without warning', () => {
  const r = evaluateBindMounts([{ host_path: '/opt/project-nomad/storage/myapp', container_path: '/data' }], ROOT);
  assert.deepEqual([r.blocked.length, r.warnings.length], [0, 0]);
});
test('guard: warns (but allows) paths outside the storage root', () => {
  const r = evaluateBindMounts([{ host_path: '/home/user/data', container_path: '/data' }], ROOT);
  assert.deepEqual([r.blocked.length, r.warnings.length], [0, 1]);
});
test('guard: resolves .. before matching (no traversal escape)', () => {
  assert.equal(evaluateBindMounts([{ host_path: '/srv/../etc/shadow', container_path: '/data' }], ROOT).blocked.length, 1);
});
test('guard: requires absolute container paths', () => {
  assert.equal(evaluateBindMounts([{ host_path: '/opt/project-nomad/storage/x', container_path: 'relative' }], ROOT).blocked.length, 1);
});
test('guard: hard-blocks a colon in the host path', () => {
  assert.equal(evaluateBindMounts([{ host_path: '/etc:foo', container_path: '/data' }], ROOT).blocked.length, 1);
});
test('guard: hard-blocks a colon in the container path', () => {
  assert.equal(evaluateBindMounts([{ host_path: '/opt/project-nomad/storage/x', container_path: '/data:ro' }], ROOT).blocked.length, 1);
});
test('guard: warns on the latest tag', () => {
  const r = evaluateImageReference('nginx:latest');
  assert.equal(r.blocked.length, 0);
  assert.ok(r.warnings.some((w) => w.includes('moving tag')));
});
test('guard: warns when no tag is given', () => {
  assert.ok(evaluateImageReference('nginx').warnings.some((w) => w.includes('moving tag')));
});
test('guard: is clean for a pinned image from a trusted registry', () => {
  const r = evaluateImageReference('ghcr.io/stirling-tools/s-pdf:0.30.1');
  assert.deepEqual([r.blocked.length, r.warnings.length], [0, 0]);
});
test('guard: warns on an untrusted registry', () => {
  assert.ok(evaluateImageReference('myregistry.example.com/app:1.0.0').warnings.some((w) => w.includes('trusted registries')));
});
test('guard: blocks a malformed reference', () => {
  assert.equal(evaluateImageReference('not a valid image!!').blocked.length, 1);
});
test('guard: accepts a digest-pinned image without a moving-tag warning', () => {
  const r = evaluateImageReference('ghcr.io/org/app@sha256:' + 'a'.repeat(64));
  assert.deepEqual([r.blocked.length, r.warnings.length], [0, 0]);
});

// ── Whole manifests ───────────────────────────────────────────────────────────────────────────

test('all 18 catalog apps pass the guard with no blocks', () => {
  for (const app of catalog) {
    const r = evaluateManifest(app, { storageRoot: STORAGE, reservedPorts: [8380] });
    assert.deepEqual(r.blocked, [], app.id);
  }
});

function variant(change: (m: AppManifest) => void): AppManifest {
  const m = structuredClone(kiwix);
  change(m);
  return m;
}

test('manifest guard: blocks a socket mount, a host-root mount, unknown Docker settings, a box port and bad volume options', () => {
  const cases: [string, AppManifest][] = [
    ['socket', variant((m) => m.volumes.push({ source: '/var/run/docker.sock', target: '/var/run/docker.sock', mode: null }))],
    ['host root', variant((m) => m.volumes.push({ source: '/', target: '/host', mode: 'ro' }))],
    ['install tree', variant((m) => m.volumes.push({ source: '/opt/fraymus', target: '/x', mode: null }))],
    ['privileged', variant((m) => (m.dockerExtra.hostConfig.Privileged = true))],
    ['host network', variant((m) => (m.dockerExtra.hostConfig.NetworkMode = 'host'))],
    ['box port', variant((m) => (m.ports[0].host = 8380))],
    ['volume option', variant((m) => (m.volumes[0].mode = 'rshared'))],
    ['self dependency', variant((m) => (m.dependsOn = m.id))],
  ];
  for (const [what, m] of cases) {
    assert.ok(evaluateManifest(m, { storageRoot: STORAGE, reservedPorts: [8380] }).blocked.length > 0, what);
  }
});

// ── Compose ───────────────────────────────────────────────────────────────────────────────────

test('each manifest becomes a compose project with the right ports, volumes and env', () => {
  const c = manifestToCompose(kiwix, { storageRoot: STORAGE, network: 'fraymus_apps' });
  const svc = c.services.nomad_kiwix_server as Record<string, unknown>;
  assert.equal(c.name, 'fraymus-app-nomad_kiwix_server');
  assert.deepEqual(svc.ports, ['8090:8080/tcp']);
  assert.deepEqual(svc.volumes, [`${STORAGE}/zim:/data`]);
  assert.equal(svc.container_name, 'nomad_kiwix_server');
  const translate = manifestToCompose(catalog.find((a) => a.id === 'nomad_translate')!, { storageRoot: STORAGE, network: 'fraymus_apps' });
  assert.equal((translate.services.nomad_translate as { environment: Record<string, string> }).environment.KIWIX, 'http://nomad_kiwix_server:8080');
  const dollar = manifestToCompose(variant((m) => m.env.push({ name: 'SECRET', value: 'a$HOME${PATH}' })), { storageRoot: STORAGE, network: 'n' });
  assert.equal((dollar.services.nomad_kiwix_server as { environment: Record<string, string> }).environment.SECRET, 'a$$HOME$${PATH}');
});

test('docker compose config accepts every catalog app', { skip: !hasCompose && 'docker compose is not installed here' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'fraymus-compose-'));
  try {
    for (const app of catalog) {
      const file = join(dir, `${app.id}.json`);
      writeFileSync(file, JSON.stringify(manifestToCompose(app, { storageRoot: STORAGE, network: 'fraymus_apps' })));
      const out = execFileSync('docker', ['compose', '-f', file, 'config', '--format', 'json'], { encoding: 'utf8' });
      const cfg = JSON.parse(out);
      const svc = cfg.services[app.id];
      assert.equal(svc.image, app.image, app.id);
      assert.equal((svc.ports ?? []).length, app.ports.filter((p) => p.host !== null).length, `${app.id} ports`);
      assert.equal((svc.volumes ?? []).length, app.volumes.length, `${app.id} volumes`);
    }
    // A value with $ is passed through literally, not read as a variable. compose config prints
    // the result still escaped ($$), and without the escaping the variable really would be filled in.
    const env = { ...process.env, HOME: '/home/should-not-appear' };
    const file = join(dir, 'dollar.json');
    writeFileSync(file, JSON.stringify(manifestToCompose(variant((m) => m.env.push({ name: 'SECRET', value: 'a$HOME${PATH}' })), { storageRoot: STORAGE, network: 'n' })));
    const cfg = JSON.parse(execFileSync('docker', ['compose', '-f', file, 'config', '--format', 'json'], { encoding: 'utf8', env }));
    assert.equal(cfg.services.nomad_kiwix_server.environment.SECRET, 'a$$HOME$${PATH}');
    const raw = { services: { x: { image: 'alpine:3.20', environment: { SECRET: 'a$HOME' } } } };
    writeFileSync(file, JSON.stringify(raw));
    const unescaped = JSON.parse(execFileSync('docker', ['compose', '-f', file, 'config', '--format', 'json'], { encoding: 'utf8', env }));
    assert.equal(unescaped.services.x.environment.SECRET, 'a/home/should-not-appear');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the box layout: only the installer gets Docker, it has no network, and the core is on 127.0.0.1', { skip: !hasCompose && 'docker compose is not installed here' }, () => {
  const cfg = JSON.parse(execFileSync('docker', ['compose', '-f', deployCompose, 'config', '--format', 'json'], { encoding: 'utf8' }));
  const mounts = (svc: { volumes?: { source: string }[] }) => (svc.volumes ?? []).map((v) => v.source);
  assert.ok(mounts(cfg.services.installer).includes('/var/run/docker.sock'));
  assert.ok(!mounts(cfg.services.core).some((s: string) => s.includes('docker.sock')));
  assert.equal(cfg.services.installer.network_mode, 'none');
  assert.ok(cfg.services.core.ports.every((p: { host_ip: string }) => p.host_ip === '127.0.0.1'));
  assert.ok(!mounts(cfg.services.installer).some((s: string) => s.endsWith('receipts.key.json')), 'the installer must not see the private key');
  assert.deepEqual(cfg.services.installer.cap_add, ['CHOWN']);
});

// ── Signed plans ──────────────────────────────────────────────────────────────────────────────

class FakeRunner implements ComposeRunner {
  calls: string[][] = [];
  configCode = 0;
  async run(args: string[]): Promise<RunResult> {
    this.calls.push(args);
    return { code: args.includes('config') ? this.configCode : 0, stdout: '', stderr: '' };
  }
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'fraymus-installer-'));
  const core = await createSigner();
  const runner = new FakeRunner();
  let now = Date.parse('2026-12-16T03:00:00Z');
  const installer = new Installer({ trustedPublicKey: core.publicKey, stateDir: dir, runner, reservedPorts: [8380], clock: () => now });
  return { dir, core, runner, installer, tick: (ms: number) => (now += ms), now: () => now };
}

const req = (app: AppManifest, action: 'install' | 'start' | 'stop' | 'uninstall' = 'install', force = false) => ({ action, app, storageRoot: STORAGE, network: 'fraymus_apps', force });

test('a plan signed by the core installs the app with docker compose, through argv, never a shell', async () => {
  const s = await setup();
  try {
    const out = await s.installer.execute(await signPlan(req(kiwix), s.core, s.now()));
    assert.equal(out.status, 'done', out.reasons.join('; '));
    const file = s.installer.composeFile('nomad_kiwix_server');
    assert.deepEqual(s.runner.calls, [composeArgs.config(projectName(kiwix.id), file), composeArgs.up(projectName(kiwix.id), file)]);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).services.nomad_kiwix_server.image, kiwix.image);
    const stop = await s.installer.execute(await signPlan(req(kiwix, 'stop'), s.core, s.now()));
    assert.equal(stop.status, 'done');
    const down = await s.installer.execute(await signPlan(req(kiwix, 'uninstall'), s.core, s.now()));
    assert.equal(down.status, 'done');
    assert.ok(!s.runner.calls.at(-1)!.includes('-v'), 'uninstall keeps the data');
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('refuses: unsigned, signed by another key, tampered, expired, from the future, too long-lived, replayed', async () => {
  const s = await setup();
  try {
    const good = await signPlan(req(kiwix), s.core, s.now());
    const refused = async (x: unknown, why: RegExp) => {
      const out = await s.installer.execute(x);
      assert.equal(out.status, 'refused', `expected refusal: ${why}`);
      assert.match(out.reasons.join(' '), why);
    };
    await refused(good.plan, /exactly plan, keyId and signature/);
    await refused({ ...good, signature: undefined }, /exactly plan, keyId and signature|not written/);
    const stranger = await createSigner();
    await refused(await signPlan(req(kiwix), stranger, s.now()), /does not trust/);
    await refused({ ...(await signPlan(req(kiwix), stranger, s.now())), keyId: s.core.keyId }, /does not match/);
    const tampered: SignedPlan = structuredClone(good);
    tampered.plan.app!.volumes.push({ source: '/var/run/docker.sock', target: '/var/run/docker.sock', mode: null });
    await refused(tampered, /does not match/);
    const forced: SignedPlan = structuredClone(good);
    forced.plan.force = true;
    await refused(forced, /does not match/);
    await refused(await signPlan(req(kiwix), s.core, s.now() - MAX_PLAN_LIFETIME_MS - 1000), /expired/);
    await refused(await signPlan(req(kiwix), s.core, s.now() + 10 * 60_000), /future/);
    await refused(await signPlan(req(kiwix), s.core, s.now(), 60 * 60_000), /longer than allowed/);
    assert.equal(s.runner.calls.length, 0, 'nothing ran');
    assert.equal((await s.installer.execute(good)).status, 'done');
    await refused(good, /already used/);
    assert.equal(s.runner.calls.length, 2, 'the replay did not run');
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('a validly signed plan that asks for the socket or the host root is still refused', async () => {
  const s = await setup();
  try {
    const socket = variant((m) => m.volumes.push({ source: '/var/run/docker.sock', target: '/var/run/docker.sock', mode: null }));
    const root = variant((m) => m.volumes.push({ source: '/', target: '/host', mode: 'ro' }));
    for (const app of [socket, root]) {
      const out = await s.installer.execute(await signPlan(req(app, 'install', true), s.core, s.now()));
      assert.equal(out.status, 'refused');
      assert.ok(out.reasons.some((r) => /Docker socket|system directory|box's own files/.test(r)), out.reasons.join('; '));
    }
    assert.equal(s.runner.calls.length, 0);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('warnings need the owner\'s force; a block never yields to it', async () => {
  const s = await setup();
  try {
    const moving = variant((m) => (m.image = 'ghcr.io/kiwix/kiwix-serve:latest'));
    const out = await s.installer.execute(await signPlan(req(moving), s.core, s.now()));
    assert.equal(out.status, 'refused');
    assert.ok(out.warnings.some((w) => w.includes('moving tag')));
    assert.equal((await s.installer.execute(await signPlan(req(moving, 'install', true), s.core, s.now()))).status, 'done');
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('stop, start and uninstall need the app to be installed first; a failed compose check keeps the old file', async () => {
  const s = await setup();
  try {
    assert.match((await s.installer.execute(await signPlan(req(kiwix, 'stop'), s.core, s.now()))).reasons[0], /not installed/);
    assert.equal((await s.installer.execute(await signPlan(req(kiwix), s.core, s.now()))).status, 'done');
    const file = s.installer.composeFile(kiwix.id);
    const before = readFileSync(file, 'utf8');
    s.runner.configCode = 1;
    const changed = variant((m) => (m.ports[0].host = 8091));
    const out = await s.installer.execute(await signPlan(req(changed), s.core, s.now()));
    assert.equal(out.status, 'failed');
    assert.equal(readFileSync(file, 'utf8'), before);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('over its Unix socket (mode 600), the installer takes the plan the core signs and refuses one it did not', async () => {
  const s = await setup();
  const sock = join(s.dir, 'installer.sock');
  const server = createInstallerServer(s.installer);
  try {
    await listenOnSocket(server, sock);
    assert.equal(statSync(sock).mode & 0o777, 0o600);
    const ok = await sendPlan(sock, await signPlan(req(kiwix), s.core, s.now()));
    assert.equal(ok.status, 200);
    assert.equal(ok.outcome.status, 'done');
    const bad = await sendPlan(sock, await signPlan(req(kiwix), await createSigner(), s.now()));
    assert.equal(bad.status, 403);
    assert.equal(bad.outcome.status, 'refused');
  } finally {
    await new Promise((r) => server.close(r));
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('the core\'s own receipt key signs plans the installer accepts, and the core writes only its public half for it', async () => {
  const { createCore } = await import('../../core/src/index.ts');
  const dataDir = mkdtempSync(join(tmpdir(), 'fraymus-core-key-'));
  try {
    const core = await createCore({ dataDir, port: 0 });
    const pub = readFileSync(join(dataDir, 'keys', 'receipts.pub'), 'utf8').trim();
    assert.equal(pub, core.state.chain.signer.publicKey);
    assert.ok(!pub.includes('privateKey'));
    const stateDir = mkdtempSync(join(tmpdir(), 'fraymus-installer-'));
    const installer = new Installer({ trustedPublicKey: pub, stateDir, runner: new FakeRunner() });
    const out = await installer.execute(await signPlan(req(kiwix), core.state.chain.signer));
    assert.equal(out.status, 'done', out.reasons.join('; '));
    await core.close();
    rmSync(stateDir, { recursive: true, force: true });
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('the real Docker runner passes arguments without a shell', { skip: !hasCompose && 'docker compose is not installed here' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fraymus-runner-'));
  try {
    const file = join(dir, 'compose.json');
    writeFileSync(file, JSON.stringify(manifestToCompose(kiwix, { storageRoot: STORAGE, network: 'fraymus_apps' })));
    const r = await new DockerCli().run(composeArgs.config(projectName(kiwix.id), file));
    assert.equal(r.code, 0, r.stderr);
    // A file name full of shell characters is just a (missing) file name to docker, not a command.
    const trap = join(dir, 'x; touch pwned; echo .json');
    const bad = await new DockerCli().run(composeArgs.config('p', trap));
    assert.notEqual(bad.code, 0);
    assert.equal(existsSync(join(process.cwd(), 'pwned')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

