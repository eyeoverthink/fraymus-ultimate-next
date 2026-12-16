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
  parsePs, type ComposeRunner, type RunResult,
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

/** As the core sends it: secrets filled in. */
const filled = (m: AppManifest): AppManifest => ({ ...m, env: m.env.map((e) => ({ ...e, value: e.value.replace(/\$\{secret:[A-Z0-9_]+\}/g, 'x'.repeat(64)) })) });

test('all 18 catalog apps pass the guard with no blocks, once the core has filled in their secrets', () => {
  for (const app of catalog) {
    const r = evaluateManifest(filled(app), { storageRoot: STORAGE, reservedPorts: [8380] });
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
  // Step 16: with the network listener turned on (install.sh --lan), only its HTTPS port leaves the machine.
  const lan = JSON.parse(execFileSync('docker', ['compose', '-f', deployCompose, 'config', '--format', 'json'], { encoding: 'utf8', env: { ...process.env, FRAYMUS_LAN_BIND: '0.0.0.0' } }));
  const open = lan.services.core.ports.filter((p: { host_ip: string }) => p.host_ip !== '127.0.0.1').map((p: { target: number; published: string }) => `${p.published}->${p.target}`);
  assert.deepEqual(open, ['8443->8443']);
  assert.ok(!mounts(cfg.services.installer).some((s: string) => s.endsWith('receipts.key.json')), 'the installer must not see the private key');
  assert.deepEqual(cfg.services.installer.cap_add, ['CHOWN']);
});

// ── Signed plans ──────────────────────────────────────────────────────────────────────────────

/** Stands in for docker: keeps which image each project runs and whether it is up. */
class FakeRunner implements ComposeRunner {
  calls: string[][] = [];
  configCode = 0;
  /** Images that cannot be pulled. */
  missing = new Set<string>();
  /** Images whose container exits straight away. */
  crashing = new Set<string>();
  /** Health reported for an image's container ('' = no health check). */
  health = new Map<string, string>();
  networks = new Set<string>();
  running = new Map<string, { image: string; state: string }>();
  async run(args: string[]): Promise<RunResult> {
    this.calls.push(args);
    const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' });
    if (args[0] === 'network') {
      const name = args.at(-1)!;
      if (args[1] === 'inspect') return this.networks.has(name) ? ok(name) : { code: 1, stdout: '', stderr: 'no such network' };
      this.networks.add(name);
      return ok();
    }
    const project = args[args.indexOf('-p') + 1];
    const file = args[args.indexOf('-f') + 1];
    const verb = args[args.indexOf('-f') + 2];
    const app = () => {
      const c = JSON.parse(readFileSync(file, 'utf8'));
      const id = Object.keys(c.services).find((k) => !k.endsWith('-prepare'))!;
      return { id, image: c.services[id].image as string };
    };
    switch (verb) {
      case 'config':
        return { code: this.configCode, stdout: '', stderr: this.configCode ? 'bad file' : '' };
      case 'pull':
        return this.missing.has(app().image) ? { code: 1, stdout: '', stderr: `manifest for ${app().image} not found` } : ok();
      case 'up': {
        const { image } = app();
        if (this.missing.has(image)) return { code: 1, stdout: '', stderr: 'pull access denied' };
        this.running.set(project, { image, state: this.crashing.has(image) ? 'exited' : 'running' });
        return ok();
      }
      case 'ps': {
        const r = this.running.get(project);
        if (!r) return ok();
        return ok(JSON.stringify({ Service: app().id, State: r.state, Health: this.health.get(r.image) ?? '' }) + '\n');
      }
      case 'stop':
        if (this.running.has(project)) this.running.get(project)!.state = 'exited';
        return ok();
      case 'start':
        if (this.running.has(project)) this.running.get(project)!.state = this.crashing.has(this.running.get(project)!.image) ? 'exited' : 'running';
        return ok();
      case 'down':
        this.running.delete(project);
        return ok();
      default:
        return ok();
    }
  }
  verbs() {
    return this.calls.map((c) => (c[0] === 'network' ? `network ${c[1]}` : c[c.indexOf('-f') + 2]));
  }
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'fraymus-installer-'));
  const core = await createSigner();
  const runner = new FakeRunner();
  let now = Date.parse('2026-12-16T03:00:00Z');
  const installer = new Installer({
    trustedPublicKey: core.publicKey, stateDir: dir, runner, reservedPorts: [8380], clock: () => now,
    sleep: async (ms) => void (now += ms),
  });
  return { dir, core, runner, installer, tick: (ms: number) => (now += ms), now: () => now };
}

type Action = 'install' | 'update' | 'rollback' | 'start' | 'stop' | 'uninstall';
const req = (app: AppManifest, action: Action = 'install', force = false) => ({ action, app, storageRoot: STORAGE, network: 'fraymus_apps', force });

test('a plan signed by the core installs the app with docker compose, through argv, never a shell, and waits for it to stay up', async () => {
  const s = await setup();
  try {
    const out = await s.installer.execute(await signPlan(req(kiwix), s.core, s.now()));
    assert.equal(out.status, 'done', out.reasons.join('; '));
    assert.equal(out.image, kiwix.image);
    const file = s.installer.composeFile('nomad_kiwix_server');
    const p = projectName(kiwix.id);
    // No health check: up, then running now and still running 5 s later (the original's settle time).
    assert.deepEqual(s.runner.calls, [composeArgs.config(p, file), composeArgs.up(p, file), composeArgs.ps(p, file), composeArgs.ps(p, file)]);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).services.nomad_kiwix_server.image, kiwix.image);
    const stop = await s.installer.execute(await signPlan(req(kiwix, 'stop'), s.core, s.now()));
    assert.equal(stop.status, 'done');
    const down = await s.installer.execute(await signPlan(req(kiwix, 'uninstall'), s.core, s.now()));
    assert.equal(down.status, 'done');
    assert.ok(!s.runner.calls.at(-1)!.includes('-v'), 'uninstall keeps the data');
    assert.equal(s.installer.isInstalled(kiwix.id), false);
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
    const stop = await signPlan(req(kiwix, 'stop'), s.core, s.now());
    assert.equal((await s.installer.execute(stop)).status, 'done');
    const ran = s.runner.calls.length;
    await refused(stop, /already used/);
    assert.equal(s.runner.calls.length, ran, 'the replay did not run');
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
      for (const action of ['install', 'update'] as const) {
        const out = await s.installer.execute(await signPlan(req(app, action, true), s.core, s.now()));
        assert.equal(out.status, 'refused');
        if (action === 'install') assert.ok(out.reasons.some((r) => /Docker socket|system directory|box's own files/.test(r)), out.reasons.join('; '));
      }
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

test('stop, start, update, rollback and uninstall need the app installed; install twice is refused; a failed compose check keeps the old file', async () => {
  const s = await setup();
  try {
    for (const action of ['stop', 'start', 'update', 'rollback', 'uninstall'] as const) {
      assert.match((await s.installer.execute(await signPlan(req(kiwix, action), s.core, s.now()))).reasons[0], /not installed/, action);
    }
    assert.equal((await s.installer.execute(await signPlan(req(kiwix), s.core, s.now()))).status, 'done');
    assert.match((await s.installer.execute(await signPlan(req(kiwix), s.core, s.now()))).reasons[0], /already installed/);
    assert.match((await s.installer.execute(await signPlan(req(kiwix, 'rollback'), s.core, s.now()))).reasons[0], /no earlier version/);
    const file = s.installer.composeFile(kiwix.id);
    const before = readFileSync(file, 'utf8');
    s.runner.configCode = 1;
    const changed = variant((m) => (m.ports[0].host = 8091));
    const out = await s.installer.execute(await signPlan(req(changed, 'update'), s.core, s.now()));
    assert.equal(out.status, 'failed');
    assert.match(out.reasons.join(' '), /Nothing was changed/);
    assert.equal(readFileSync(file, 'utf8'), before);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

// ── Update and rollback (port of DockerService.updateContainer) ───────────────────────────────

const kiwixAt = (tag: string) => variant((m) => (m.image = `ghcr.io/kiwix/kiwix-serve:${tag}`));

test('update pulls first, then swaps to the new version, and keeps the old one as the way back', async () => {
  const s = await setup();
  try {
    await s.installer.execute(await signPlan(req(kiwix), s.core, s.now()));
    s.runner.calls = [];
    const out = await s.installer.execute(await signPlan(req(kiwixAt('3.8.2'), 'update'), s.core, s.now()));
    assert.equal(out.status, 'done', out.reasons.join('; '));
    assert.equal(out.image, 'ghcr.io/kiwix/kiwix-serve:3.8.2');
    assert.deepEqual(s.runner.verbs(), ['config', 'pull', 'up', 'ps', 'ps']);
    assert.equal(s.runner.running.get(projectName(kiwix.id))!.image, 'ghcr.io/kiwix/kiwix-serve:3.8.2');
    assert.match(readFileSync(s.installer.previousFile(kiwix.id), 'utf8'), /kiwix-serve:3\.8\.1/);
    // Rollback goes back to 3.8.1; a second rollback goes forward to 3.8.2 again.
    const back = await s.installer.execute(await signPlan(req(kiwix, 'rollback'), s.core, s.now()));
    assert.equal(back.status, 'done', back.reasons.join('; '));
    assert.equal(back.image, kiwix.image);
    assert.equal(s.runner.running.get(projectName(kiwix.id))!.image, kiwix.image);
    const again = await s.installer.execute(await signPlan(req(kiwix, 'rollback'), s.core, s.now()));
    assert.equal(again.image, 'ghcr.io/kiwix/kiwix-serve:3.8.2');
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('an image that cannot be pulled changes nothing: the old version never stops', async () => {
  const s = await setup();
  try {
    await s.installer.execute(await signPlan(req(kiwix), s.core, s.now()));
    const before = readFileSync(s.installer.composeFile(kiwix.id), 'utf8');
    s.runner.missing.add('ghcr.io/kiwix/kiwix-serve:9.9.9');
    s.runner.calls = [];
    const out = await s.installer.execute(await signPlan(req(kiwixAt('9.9.9'), 'update'), s.core, s.now()));
    assert.equal(out.status, 'failed');
    assert.match(out.reasons.join(' '), /Could not pull .*9\.9\.9.*Nothing was changed/);
    assert.deepEqual(s.runner.verbs(), ['config', 'pull'], 'no up, no stop');
    assert.equal(readFileSync(s.installer.composeFile(kiwix.id), 'utf8'), before);
    assert.equal(s.runner.running.get(projectName(kiwix.id))!.image, kiwix.image);
    assert.equal(existsSync(s.installer.previousFile(kiwix.id)), false, 'no rollback point for an update that never happened');
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('a new version that does not stay up is rolled back automatically, and the earlier rollback point is kept', async () => {
  const s = await setup();
  try {
    await s.installer.execute(await signPlan(req(kiwixAt('3.8.0')), s.core, s.now()));
    await s.installer.execute(await signPlan(req(kiwix, 'update'), s.core, s.now())); // 3.8.0 → 3.8.1
    const prevBefore = readFileSync(s.installer.previousFile(kiwix.id), 'utf8');
    s.runner.crashing.add('ghcr.io/kiwix/kiwix-serve:4.0.0');
    const out = await s.installer.execute(await signPlan(req(kiwixAt('4.0.0'), 'update'), s.core, s.now()));
    assert.equal(out.status, 'failed');
    assert.equal(out.rolledBack, true);
    assert.equal(out.image, kiwix.image);
    assert.match(out.reasons.join(' '), /did not come up: the container is exited.*Rolled back to ghcr\.io\/kiwix\/kiwix-serve:3\.8\.1, which is running/);
    assert.equal(s.runner.running.get(projectName(kiwix.id))!.image, kiwix.image);
    assert.equal(s.runner.running.get(projectName(kiwix.id))!.state, 'running');
    assert.equal(readFileSync(s.installer.previousFile(kiwix.id), 'utf8'), prevBefore, 'rollback still goes to 3.8.0');
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('with a health check: waits for healthy; unhealthy rolls back; still starting at the deadline is accepted', async () => {
  const s = await setup();
  try {
    const checked = (tag: string) => variant((m) => {
      m.image = `ghcr.io/kiwix/kiwix-serve:${tag}`;
      m.healthcheck = { test: ['CMD', 'wget', '-q', '-O-', 'http://localhost:8080/'], intervalSec: 10, timeoutSec: 5, retries: 3, startPeriodSec: 30 };
    });
    s.runner.health.set('ghcr.io/kiwix/kiwix-serve:3.8.1', 'healthy');
    assert.equal((await s.installer.execute(await signPlan(req(checked('3.8.1')), s.core, s.now()))).status, 'done');
    s.runner.health.set('ghcr.io/kiwix/kiwix-serve:3.8.2', 'unhealthy');
    const bad = await s.installer.execute(await signPlan(req(checked('3.8.2'), 'update'), s.core, s.now()));
    assert.equal(bad.rolledBack, true);
    assert.match(bad.reasons[0], /failed its health check/);
    s.runner.health.set('ghcr.io/kiwix/kiwix-serve:3.8.3', 'starting');
    const t0 = s.now();
    const slow = await s.installer.execute(await signPlan(req(checked('3.8.3'), 'update'), s.core, s.now()));
    assert.equal(slow.status, 'done', 'a slow boot that is still running is not rolled back');
    assert.ok(s.now() - t0 >= 30_000 + 120_000, 'it waited the start period plus the time allowed');
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('an install that does not come up is taken away again, its data kept, so it can be tried again', async () => {
  const s = await setup();
  try {
    s.runner.crashing.add(kiwix.image);
    const out = await s.installer.execute(await signPlan(req(kiwix), s.core, s.now()));
    assert.equal(out.status, 'failed');
    assert.match(out.reasons[0], /did not come up.*data folder is kept/);
    assert.equal(s.installer.isInstalled(kiwix.id), false);
    assert.equal(s.runner.verbs().at(-1), 'down');
    assert.ok(!s.runner.calls.at(-1)!.includes('-v'));
    s.runner.crashing.clear();
    assert.equal((await s.installer.execute(await signPlan(req(kiwix), s.core, s.now()))).status, 'done');
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('a stack member gets its stack network made once, and the guard refuses an unfilled secret', async () => {
  const s = await setup();
  try {
    const member = variant((m) => {
      m.id = 'fraymus-pgvector';
      m.stack = 'spine';
      m.env = [{ name: 'POSTGRES_PASSWORD', value: 's3cret' }];
    });
    assert.equal((await s.installer.execute(await signPlan(req(member), s.core, s.now()))).status, 'done');
    assert.deepEqual(s.runner.verbs().slice(0, 2), ['network inspect', 'network create']);
    assert.ok(s.runner.networks.has('fraymus-stack-spine'));
    const compose = JSON.parse(readFileSync(s.installer.composeFile('fraymus-pgvector'), 'utf8'));
    assert.deepEqual(compose.networks.net, { external: true, name: 'fraymus-stack-spine' });
    const unfilled = variant((m) => m.env.push({ name: 'PW', value: '${secret:PW}' }));
    const out = await s.installer.execute(await signPlan(req(unfilled, 'install', true), s.core, s.now()));
    assert.equal(out.status, 'refused');
    assert.match(out.reasons.join(' '), /secret that was not filled in/);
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
    const installer = new Installer({ trustedPublicKey: pub, stateDir, runner: new FakeRunner(), sleep: async () => {} });
    const out = await installer.execute(await signPlan(req(kiwix), core.state.chain.signer));
    assert.equal(out.status, 'done', out.reasons.join('; '));
    await core.close();
    rmSync(stateDir, { recursive: true, force: true });
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('compose ps output is read in both forms docker prints', () => {
  const row = { Service: 'a', State: 'running', Health: 'healthy' };
  assert.deepEqual(parsePs(JSON.stringify(row) + '\n' + JSON.stringify({ ...row, Service: 'b' }) + '\n'), [row, { ...row, Service: 'b' }]);
  assert.deepEqual(parsePs(JSON.stringify([row])), [row]);
  assert.deepEqual(parsePs(''), []);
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


// ── Step 5: the stacks and the new manifest fields, through docker compose ─────────────────────

const stacksDir = fileURLToPath(new URL('../../../catalog/stacks', import.meta.url));
const stacks = readdirSync(stacksDir).sort().map((f) => JSON.parse(readFileSync(join(stacksDir, f), 'utf8')) as { id: string; members: AppManifest[] });
const members = stacks.flatMap((s) => s.members);

test('the four Fraymus stacks are here, and every member passes the guard once its secrets are filled in', () => {
  assert.deepEqual(stacks.map((s) => s.id), ['media', 'spine', 'supply', 'train']);
  assert.equal(members.length, 14);
  for (const m of members) {
    const r = evaluateManifest(filled(m), { storageRoot: STORAGE, reservedPorts: [8380] });
    assert.deepEqual(r.blocked, [], m.id);
    assert.ok(!m.volumes.some((v) => v.source.includes('docker.sock')), `${m.id} must not get Docker`);
  }
});

test('compose files for the new fields: stack network, configs, GPU, health check, bind address, prepare step', () => {
  const pg = members.find((m) => m.id === 'fraymus-pgvector')!;
  const c = manifestToCompose(filled(pg), { storageRoot: STORAGE, network: 'fraymus_apps' });
  const svc = c.services['fraymus-pgvector'];
  assert.deepEqual(c.networks.net, { external: true, name: 'fraymus-stack-spine' });
  assert.deepEqual(svc.ports, ['127.0.0.1:5433:5432/tcp']);
  assert.equal(Object.keys(c.configs!).length, 2);
  assert.match(c.configs!.c1.content, /\$\$\{HINDSIGHT_DB_PASSWORD/, 'shell variables in a config file stay literal');
  assert.deepEqual((svc.healthcheck as { test: string[] }).test, ['CMD-SHELL', 'pg_isready -U fraymus -d fraymus']);
  const comfy = manifestToCompose(members.find((m) => m.id === 'fraymus-comfyui')!, { storageRoot: STORAGE, network: 'fraymus_apps' });
  assert.deepEqual((comfy.services['fraymus-comfyui'].deploy as any).resources.reservations.devices, [{ driver: 'nvidia', count: 'all', capabilities: ['gpu'] }]);
  const k = manifestToCompose(kiwix, { storageRoot: STORAGE, network: 'fraymus_apps' });
  assert.deepEqual(k.services.nomad_kiwix_server.depends_on, { 'nomad_kiwix_server-prepare': { condition: 'service_completed_successfully' } });
  const prep = k.services['nomad_kiwix_server-prepare'];
  assert.equal(prep.image, kiwix.image);
  assert.equal(prep.restart, 'no');
  assert.deepEqual(prep.volumes, [`${STORAGE}/zim:/data`]);
  assert.match((prep.entrypoint as string[])[2], /sha256sum -c -.*kiwix-manage kiwix-library\.xml add/);
});

test('docker compose config accepts every stack member and the Kiwix prepare step', { skip: !hasCompose && 'docker compose is not installed here' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'fraymus-compose-'));
  try {
    for (const app of [...members, kiwix, catalog.find((a) => a.id === 'nomad_jellyfin')!]) {
      const file = join(dir, `${app.id}.json`);
      writeFileSync(file, JSON.stringify(manifestToCompose(filled(app), { storageRoot: STORAGE, network: 'fraymus_apps' })));
      const cfg = JSON.parse(execFileSync('docker', ['compose', '-f', file, 'config', '--format', 'json'], { encoding: 'utf8' }));
      assert.equal(cfg.services[app.id].image, app.image, app.id);
      if (app.gpu) assert.equal(cfg.services[app.id].deploy.resources.reservations.devices[0].driver, 'nvidia');
      if (app.healthcheck) assert.ok(cfg.services[app.id].healthcheck.test.length >= 2, app.id);
      if (app.configs?.length) assert.equal(cfg.services[app.id].configs.length, app.configs.length, app.id);
      if (app.prepare) assert.equal(cfg.services[app.id].depends_on[`${app.id}-prepare`].condition, 'service_completed_successfully');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
