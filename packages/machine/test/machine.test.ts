import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_PROFILE, amdGfxFromName, contextForModel, detectGpu, findMachinePaths, gfxFromTargetVersion, loadProfile,
  ollamaEnv, profileFrom, resolveMachine, type GpuProbe,
} from '../src/index.ts';

/** A machine made of files: sysfs paths, program output and Docker's runtimes. */
function fakeProbe(o: { files?: Record<string, string>; smi?: string; runtimes?: string[] | null }): GpuProbe {
  const files = o.files ?? {};
  return {
    readFile: (p) => (p in files ? files[p] : null),
    listDir: (p) => {
      const pre = p.endsWith('/') ? p : p + '/';
      return [...new Set(Object.keys(files).filter((f) => f.startsWith(pre)).map((f) => f.slice(pre.length).split('/')[0]))];
    },
    run: (cmd) => (cmd === 'nvidia-smi' ? (o.smi ?? null) : null),
    dockerRuntimes: () => (o.runtimes === undefined ? ['runc'] : o.runtimes),
  };
}
const card = (n: number, vendor: string, extra: Record<string, string> = {}) => ({
  [`/sys/class/drm/card${n}/device/vendor`]: `${vendor}\n`,
  [`/sys/class/drm/card${n}/device/class`]: '0x030000\n',
  [`/sys/class/drm/card${n}-HDMI-A-1/status`]: 'connected\n',
  ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [`/sys/class/drm/card${n}/device/${k}`, v])),
});
const kfd = (node: number, target: number) => ({ [`/sys/class/kfd/kfd/topology/nodes/${node}/properties`]: `cpu_cores_count 0\ngfx_target_version ${target}\n` });
const machine = (facts: ReturnType<typeof detectGpu>, profile = DEFAULT_PROFILE) => resolveMachine(profile, facts);

test('an NVIDIA card with the container toolkit: GPU apps get the card', () => {
  const facts = detectGpu(fakeProbe({ files: card(0, '0x10de'), smi: 'NVIDIA GeForce RTX 3090, 24576\n', runtimes: ['runc', 'nvidia'] }));
  assert.deepEqual(facts.devices, [{ vendor: 'nvidia', name: 'NVIDIA GeForce RTX 3090', vramMB: 24576, source: 'sysfs' }]);
  const m = machine(facts);
  assert.equal(m.decision.accel, 'nvidia');
  assert.deepEqual(ollamaEnv(m), {
    OLLAMA_NO_CLOUD: '1', OLLAMA_FLASH_ATTENTION: '1', OLLAMA_KV_CACHE_TYPE: 'q8_0', OLLAMA_CONTEXT_LENGTH: '8192', OLLAMA_KEEP_ALIVE: '15m',
  });
});

test('an NVIDIA card without the toolkit runs on the CPU and says how to fix it', () => {
  const m = machine(detectGpu(fakeProbe({ files: card(0, '0x10de'), runtimes: ['runc'] })));
  assert.equal(m.decision.accel, 'cpu');
  assert.match(m.decision.notes.join(' '), /NVIDIA Container Toolkit/);
});

test('WSL2: the card shows only through nvidia-smi, and a Microsoft placeholder name is dropped', () => {
  const facts = detectGpu(fakeProbe({
    files: { '/proc/version': 'Linux version 6.6.36.6-microsoft-standard-WSL2\n' },
    smi: 'Microsoft Basic Render Driver, 8192\n',
    runtimes: ['nvidia', 'runc'],
  }));
  assert.equal(facts.wsl, true);
  assert.deepEqual(facts.devices, [{ vendor: 'nvidia', name: null, vramMB: 8192, source: 'nvidia-smi' }]);
  assert.equal(machine(facts).decision.accel, 'nvidia');
});

test('a Radeon 780M with ROCm loaded: the gfx target comes from the kfd topology and gets 11.0.0', () => {
  const facts = detectGpu(fakeProbe({ files: { ...card(1, '0x1002', { mem_info_vram_total: String(4 * 1024 ** 3) }), ...kfd(0, 0), ...kfd(1, 110003) } }));
  assert.equal(facts.rocm, true);
  assert.equal(facts.amdGfx, 'gfx1103');
  const m = machine(facts);
  assert.equal(m.decision.accel, 'amd');
  assert.equal(m.decision.hsaOverride, '11.0.0');
  const env = ollamaEnv(m);
  assert.equal(env.HSA_OVERRIDE_GFX_VERSION, '11.0.0');
  assert.equal(env.OLLAMA_IGPU_ENABLE, '1');
});

test('an RX 7900 (gfx1100) is on ROCm\'s list and gets no override; the profile can force one or turn it off', () => {
  const facts = detectGpu(fakeProbe({ files: { ...card(0, '0x1002'), ...kfd(1, 110000) } }));
  assert.equal(machine(facts).decision.hsaOverride, null);
  const forced = profileFrom({ schema: 'fraymus-machine/1', gpu: { amdHsaOverride: '11.0.1' } });
  assert.equal(machine(facts, forced).decision.hsaOverride, '11.0.1');
  const p780 = detectGpu(fakeProbe({ files: { ...card(0, '0x1002'), ...kfd(1, 110003) } }));
  const off = profileFrom({ schema: 'fraymus-machine/1', gpu: { amdHsaOverride: 'none' } });
  assert.equal(machine(p780, off).decision.hsaOverride, null);
});

test('an AMD card without the ROCm driver runs on the CPU (the #1232 case), and no ROCm env leaks in', () => {
  const m = machine(detectGpu(fakeProbe({ files: card(0, '0x1002') })));
  assert.equal(m.decision.accel, 'cpu');
  assert.match(m.decision.notes.join(' '), /ROCm kernel driver/);
  assert.equal(ollamaEnv(m).HSA_OVERRIDE_GFX_VERSION, undefined);
  assert.equal(ollamaEnv(m).OLLAMA_IGPU_ENABLE, undefined);
});

test('an Intel iGPU alone, or no card at all, runs on the CPU; non-display devices are ignored', () => {
  const intel = machine(detectGpu(fakeProbe({ files: card(0, '0x8086') })));
  assert.equal(intel.decision.accel, 'cpu');
  assert.match(intel.decision.notes.join(' '), /Intel/);
  const bridge = { '/sys/class/drm/card0/device/vendor': '0x1002\n', '/sys/class/drm/card0/device/class': '0x060400\n' };
  const none = machine(detectGpu(fakeProbe({ files: bridge, runtimes: null })));
  assert.deepEqual(none.gpu.devices, []);
  assert.equal(none.gpu.nvidiaToolkit, null);
  assert.equal(none.decision.accel, 'cpu');
});

test('no card readable, but Docker has the nvidia runtime (WSL2, or a container without nvidia-smi): NVIDIA', () => {
  const m = machine(detectGpu(fakeProbe({ runtimes: ['io.containerd.runc.v2', 'nvidia', 'runc'] })));
  assert.equal(m.decision.accel, 'nvidia');
  assert.match(m.decision.notes.join(' '), /nvidia runtime|NVIDIA runtime/);
});

test('a hybrid laptop (Intel iGPU + NVIDIA) uses the NVIDIA card', () => {
  const m = machine(detectGpu(fakeProbe({ files: { ...card(0, '0x8086'), ...card(1, '0x10de') }, runtimes: ['nvidia'] })));
  assert.equal(m.decision.accel, 'nvidia');
});

test('gpu.use in the profile overrides detection', () => {
  const facts = detectGpu(fakeProbe({ files: card(0, '0x10de'), runtimes: ['nvidia'] }));
  assert.equal(machine(facts, profileFrom({ schema: 'fraymus-machine/1', gpu: { use: 'none' } })).decision.accel, 'cpu');
  assert.equal(machine(detectGpu(fakeProbe({})), profileFrom({ schema: 'fraymus-machine/1', gpu: { use: 'amd' } })).decision.accel, 'amd');
});

test('gfx targets and codenames', () => {
  assert.equal(gfxFromTargetVersion(110003), 'gfx1103');
  assert.equal(gfxFromTargetVersion(100300), 'gfx1030');
  assert.equal(gfxFromTargetVersion(90010), 'gfx90a');
  assert.equal(gfxFromTargetVersion(0), null);
  assert.equal(amdGfxFromName('Phoenix1'), 'gfx1103');
  assert.equal(amdGfxFromName('Radeon 780M Graphics'), 'gfx1103');
  assert.equal(amdGfxFromName('Navi 31 [Radeon RX 7900 XT/7900 XTX]'), 'gfx1100');
  assert.equal(amdGfxFromName('Strix Halo'), 'gfx1151');
  assert.equal(amdGfxFromName('Something new'), null);
});

test('a profile fills in the defaults, and a missing file means all defaults', () => {
  const p = profileFrom({ schema: 'fraymus-machine/1', paths: { storage: '/srv/fraymus' }, ollama: { contextLength: 16384 } });
  assert.equal(p.paths.storage, '/srv/fraymus');
  assert.equal(p.paths.data, '/var/lib/fraymus');
  assert.equal(p.ollama.contextLength, 16384);
  assert.equal(p.ollama.keepAlive, '15m');
  assert.deepEqual(loadProfile('/no/such/machine.json').profile, DEFAULT_PROFILE);
  assert.equal(loadProfile(undefined).file, null);
});

test('a profile file that breaks the schema is refused with every problem listed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'machine-'));
  try {
    const f = join(dir, 'machine.json');
    writeFileSync(f, JSON.stringify({ schema: 'fraymus-machine/1', paths: { storage: 'D:\\Models' }, ollama: { contextLength: 9000 } }));
    assert.throws(() => loadProfile(f), (e: Error) => /paths\/storage/.test(e.message) && /contextLength/.test(e.message));
    writeFileSync(f, '{ not json');
    assert.throws(() => loadProfile(f), /not valid JSON/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('turning flash attention off also drops the quantized KV cache (q8_0 needs it)', () => {
  const p = profileFrom({ schema: 'fraymus-machine/1', ollama: { flashAttention: false, kvCacheType: 'q4_0' } });
  const env = ollamaEnv(resolveMachine(p, detectGpu(fakeProbe({}))));
  assert.equal(env.OLLAMA_FLASH_ATTENTION, undefined);
  assert.equal(env.OLLAMA_KV_CACHE_TYPE, undefined);
});

// Context: llama-style model metadata (32 layers, 8 KV heads, 128-dim heads) = 128 KiB/token at f16.
const llama8b = {
  model_info: {
    'general.architecture': 'llama', 'llama.context_length': 131072, 'llama.block_count': 32,
    'llama.attention.head_count': 32, 'llama.attention.head_count_kv': 8, 'llama.embedding_length': 4096,
  },
  parameters: '',
  details: { parameter_size: '8.0B' },
};

test('context: a measured override wins, but never above the trained window or the cap', () => {
  const p = profileFrom({ schema: 'fraymus-machine/1', context: { overrides: { 'llama3.1:8b': 16384 } } });
  const m = resolveMachine(p, detectGpu(fakeProbe({})));
  assert.deepEqual(contextForModel(m, 'llama3.1:8b', llama8b), { model: 'llama3.1:8b', basis: 'measured', contextWindow: 16384, limitedBy: 'user' });
  const capped = resolveMachine(profileFrom({ schema: 'fraymus-machine/1', context: { cap: 8192, overrides: { 'llama3.1:8b': 16384 } } }), detectGpu(fakeProbe({})));
  assert.equal(contextForModel(capped, 'llama3.1:8b', llama8b).contextWindow, 8192);
});

test('context: estimated from the detected card\'s memory, or the RAM share on the CPU', () => {
  const gpu = resolveMachine(DEFAULT_PROFILE, detectGpu(fakeProbe({ files: card(0, '0x10de'), smi: 'RTX 4060, 8192\n', runtimes: ['nvidia'] })));
  const onCard = contextForModel(gpu, 'llama3.1:8b', llama8b, 4.9 * 1024 ** 3);
  assert.equal(onCard.basis, 'estimate');
  assert.equal(onCard.limitedBy, 'memory');
  assert.equal(onCard.contextWindow, 8192); // ~1.65 GiB left for KV at 128 KiB/token: 13,000 tokens, snapped down
  const cpu = resolveMachine(DEFAULT_PROFILE, detectGpu(fakeProbe({})));
  const big = contextForModel(cpu, 'llama3.1:8b', llama8b, 4.9 * 1024 ** 3, 64 * 1024 ** 3);
  assert.equal(big.contextWindow, 131072);
  assert.equal(big.limitedBy, 'model');
  assert.deepEqual(contextForModel(cpu, 'remote', null), { model: 'remote', basis: 'no-metadata', contextWindow: 8192, limitedBy: 'default' });
});

test('machine-specific paths are found; URLs, Linux paths and a regex example are not', () => {
  const found = (s: string) => findMachinePaths(s).map((h) => h.text);
  assert.deepEqual(found('- /mnt/d/Models/fraymus:/gpu-lock'), ['/mnt/d/']);
  assert.deepEqual(found('model files come from D:\\Models, mounted read-only'), ['D:\\Models']);
  assert.deepEqual(found('C:/Users/vaughn/fraymus'), ['C:/Users']);
  assert.deepEqual(found('see https://example.com/a and http://127.0.0.1:8380/'), []);
  assert.deepEqual(found('/mnt/data and /opt/fraymus/storage and /var/lib/fraymus'), []);
  assert.deepEqual(found("'/srv/w:/work:ro'"), []);
  assert.deepEqual(found('to match the string "C:\\\\" use /[A-Z]:\\\\/'), []);
  assert.deepEqual(findMachinePaths('ok\nsrc: /mnt/e/x'), [{ line: 2, text: '/mnt/e/' }]);
});
