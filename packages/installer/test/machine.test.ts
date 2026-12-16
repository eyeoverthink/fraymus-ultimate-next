// Step 13: what GPU apps get on a given machine, from its profile and detection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { AppManifest } from '../../contracts/src/types.ts';
import { createSigner } from '../../receipts/src/index.ts';
import { DEFAULT_PROFILE, composeMachine, profileFrom, resolveMachine, type ComposeMachine, type GpuFacts } from '../../machine/src/index.ts';
import { AMD_DEVICES, Installer, evaluateManifest, manifestToCompose, signPlan, type ComposeRunner } from '../src/index.ts';

const catalogDir = fileURLToPath(new URL('../../../catalog/apps', import.meta.url));
const stacksDir = fileURLToPath(new URL('../../../catalog/stacks', import.meta.url));
const ollama = JSON.parse(readFileSync(join(catalogDir, 'nomad_ollama.json'), 'utf8')) as AppManifest;
const members = readdirSync(stacksDir).flatMap((f) => (JSON.parse(readFileSync(join(stacksDir, f), 'utf8')) as { members: AppManifest[] }).members);
const comfy = members.find((m) => m.gpu === 'nvidia')!;
const STORAGE = '/opt/fraymus/storage';

const facts = (o: Partial<GpuFacts>): GpuFacts => ({ devices: [], nvidiaToolkit: null, rocm: false, amdGfx: null, wsl: false, ...o });
const NVIDIA = composeMachine(resolveMachine(DEFAULT_PROFILE, facts({ devices: [{ vendor: 'nvidia', name: 'RTX 3090', vramMB: 24576, source: 'sysfs' }], nvidiaToolkit: true })));
const AMD_780M = composeMachine(resolveMachine(DEFAULT_PROFILE, facts({ devices: [{ vendor: 'amd', name: null, vramMB: 4096, source: 'sysfs' }], rocm: true, amdGfx: 'gfx1103' })));
const CPU = composeMachine(resolveMachine(profileFrom({ schema: 'fraymus-machine/1', ollama: { contextLength: 16384 } }), facts({})));

const render = (m: AppManifest, machine?: ComposeMachine) => manifestToCompose(m, { storageRoot: STORAGE, network: 'fraymus_apps', machine }).services[m.id] as Record<string, any>;

test('Ollama on an NVIDIA machine: the card is reserved and the profile\'s settings are in its env', () => {
  const s = render(ollama, NVIDIA);
  assert.equal(s.image, 'ollama/ollama:0.33.3');
  assert.deepEqual(s.deploy.resources.reservations.devices, [{ driver: 'nvidia', count: 'all', capabilities: ['gpu'] }]);
  assert.equal(s.devices, undefined);
  assert.deepEqual(s.environment, {
    OLLAMA_NO_CLOUD: '1', OLLAMA_FLASH_ATTENTION: '1', OLLAMA_KV_CACHE_TYPE: 'q8_0', OLLAMA_CONTEXT_LENGTH: '8192', OLLAMA_KEEP_ALIVE: '15m',
  });
});

test('Ollama on a Radeon 780M with ROCm: the ROCm build, /dev/kfd and /dev/dri, and the 11.0.0 override', () => {
  const s = render(ollama, AMD_780M);
  assert.equal(s.image, 'ollama/ollama:0.33.3-rocm');
  assert.deepEqual(s.devices, AMD_DEVICES);
  assert.equal(s.deploy, undefined);
  assert.equal(s.environment.HSA_OVERRIDE_GFX_VERSION, '11.0.0');
  assert.equal(s.environment.OLLAMA_IGPU_ENABLE, '1');
});

test('Ollama on the CPU: the plain image, no devices, and the profile\'s context length', () => {
  const s = render(ollama, CPU);
  assert.equal(s.image, 'ollama/ollama:0.33.3');
  assert.equal(s.deploy, undefined);
  assert.equal(s.devices, undefined);
  assert.equal(s.environment.OLLAMA_CONTEXT_LENGTH, '16384');
  assert.equal(s.environment.HSA_OVERRIDE_GFX_VERSION, undefined);
});

test('the manifest\'s own env wins over the profile\'s, and an app without tuning gets none of it', () => {
  const own = { ...ollama, env: [{ name: 'OLLAMA_KEEP_ALIVE', value: '-1' }] };
  assert.equal(render(own, NVIDIA).environment.OLLAMA_KEEP_ALIVE, '-1');
  const kiwix = JSON.parse(readFileSync(join(catalogDir, 'nomad_kiwix_server.json'), 'utf8')) as AppManifest;
  assert.equal(render(kiwix, NVIDIA).environment, undefined);
});

test('without a machine (step 4 callers): nvidia apps keep the reservation and gpu "any" runs on the CPU', () => {
  assert.equal(render(comfy).deploy.resources.reservations.devices[0].driver, 'nvidia');
  const s = render(ollama);
  assert.equal(s.deploy, undefined);
  assert.equal(s.image, ollama.image);
});

test('an NVIDIA-only app is refused on a machine without a usable NVIDIA card, and installs on one with it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fraymus-machine-'));
  try {
    const core = await createSigner();
    const calls: string[][] = [];
    const runner: ComposeRunner = {
      async run(args) {
        calls.push(args);
        const verb = args[args.indexOf('-f') + 2];
        if (verb === 'ps') {
          const file = args[args.indexOf('-f') + 1];
          const id = Object.keys(JSON.parse(readFileSync(file, 'utf8')).services).find((k) => !k.endsWith('-prepare'));
          return { code: 0, stdout: JSON.stringify({ Service: id, State: 'running', Health: 'healthy' }) + '\n', stderr: '' };
        }
        return { code: 0, stdout: '', stderr: '' };
      },
    };
    const filledComfy = { ...comfy, env: comfy.env.map((e) => ({ ...e, value: e.value.replace(/\$\{secret:[A-Z0-9_]+\}/g, 'x'.repeat(64)) })) };
    const plan = { action: 'install' as const, app: filledComfy, storageRoot: STORAGE, network: 'fraymus_apps', force: true };
    for (const [machine, want] of [[CPU, 'refused'], [AMD_780M, 'refused'], [NVIDIA, 'done']] as const) {
      const state = mkdtempSync(join(dir, 'state-'));
      const installer = new Installer({ trustedPublicKey: core.publicKey, stateDir: state, runner, machine, sleep: async () => {} });
      const out = await installer.execute(await signPlan(plan, core));
      assert.equal(out.status, want, `${machine.accel}: ${out.reasons.join('; ')}`);
      if (want === 'refused') assert.match(out.reasons.join(' '), /needs an NVIDIA card/);
    }
    // Ollama goes in everywhere; on the AMD machine its compose file carries the ROCm build.
    const state = mkdtempSync(join(dir, 'state-'));
    const installer = new Installer({ trustedPublicKey: core.publicKey, stateDir: state, runner, machine: AMD_780M, sleep: async () => {} });
    const out = await installer.execute(await signPlan({ action: 'install', app: ollama, storageRoot: STORAGE, network: 'fraymus_apps', force: false }, core));
    assert.equal(out.status, 'done', out.reasons.join('; '));
    assert.equal(out.image, 'ollama/ollama:0.33.3-rocm');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guard: a GPU image is checked like the main one, and only goes with gpu "any"', () => {
  assert.deepEqual(evaluateManifest(ollama, { storageRoot: STORAGE }).blocked, []);
  const wrong = { ...ollama, gpu: 'nvidia' as const };
  assert.match(evaluateManifest(wrong, { storageRoot: STORAGE }).blocked.join(' '), /only used with gpu "any"/);
  const odd = { ...ollama, gpuImages: { amd: 'registry.example.net/ollama:rocm' } };
  assert.match(evaluateManifest(odd, { storageRoot: STORAGE }).warnings.join(' '), /outside the trusted registries/);
});

const hasCompose = (() => {
  try {
    execFileSync('docker', ['compose', 'version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

test('docker compose config accepts Ollama as rendered for NVIDIA, AMD and the CPU', { skip: !hasCompose && 'docker compose is not installed here' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'fraymus-compose-'));
  try {
    for (const machine of [NVIDIA, AMD_780M, CPU]) {
      const file = join(dir, `${machine.accel}.json`);
      writeFileSync(file, JSON.stringify(manifestToCompose(ollama, { storageRoot: STORAGE, network: 'fraymus_apps', machine })));
      const cfg = JSON.parse(execFileSync('docker', ['compose', '-f', file, 'config', '--format', 'json'], { encoding: 'utf8' })).services.nomad_ollama;
      if (machine.accel === 'amd') assert.deepEqual(cfg.devices.map((d: any) => d.source), ['/dev/kfd', '/dev/dri']);
      if (machine.accel === 'nvidia') assert.equal(cfg.deploy.resources.reservations.devices[0].driver, 'nvidia');
      assert.match(cfg.environment.OLLAMA_CONTEXT_LENGTH, /^\d+$/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
