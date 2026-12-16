// What graphics hardware this machine has, read without lspci or a GPU library.
//
// The original decided this in three places: install_nomad.sh (lspci, nvidia-smi, then marker
// files in storage), DockerService._detectGPUType (docker info runtimes, the marker files, lspci,
// a remembered KV value) and the AMD codename table in the install script. Here it is one probe:
//   - /sys/class/drm/card*/device: the PCI vendor of each display device. sysfs is the host's own
//     view, so this works inside a container too, where lspci is missing.
//   - /sys/class/kfd/kfd/topology/nodes/*/properties: present only when the ROCm kernel driver is
//     loaded, and it names the exact gfx target, so no codename table is needed for the override.
//     (The original learned the hard way that /dev/kfd inside a container says nothing about the
//     host; the kfd topology in sysfs does.)
//   - nvidia-smi: card names and memory, and the only view of an NVIDIA card under WSL2.
//   - Docker's runtimes: an "nvidia" runtime means the NVIDIA Container Toolkit is installed.
// Each source is optional; a missing one is simply not counted.

import { classifyGpuVendor, findUnacceleratedGpuVendor, isUnresolvedGpuModel, type GpuVendorKey } from './gpu_model.ts';
import { mapGfxToHsaOverride } from './amd_hsa_override.ts';

export interface GpuProbe {
  /** Text of a file, or null when it is missing or unreadable. */
  readFile(path: string): string | null;
  /** Names in a folder, or [] when it is missing. */
  listDir(path: string): string[];
  /** stdout of a program, or null when it is missing or fails. */
  run(cmd: string, args: string[]): string | null;
  /** Docker's runtime names (docker info), or null when Docker cannot be asked. */
  dockerRuntimes(): string[] | null;
}

export interface GpuDevice {
  vendor: GpuVendorKey;
  name: string | null;
  vramMB: number | null;
  /** Where it was seen. */
  source: 'sysfs' | 'nvidia-smi';
}

export interface GpuFacts {
  devices: GpuDevice[];
  /** True when Docker has the nvidia runtime; null when Docker could not be asked. */
  nvidiaToolkit: boolean | null;
  /** True when the ROCm kernel driver is loaded (kfd topology present with a GPU node). */
  rocm: boolean;
  /** The first AMD GPU's gfx target from the kfd topology, e.g. gfx1103. */
  amdGfx: string | null;
  /** Running under WSL2 (the GPU shows through /dev/dxg, not sysfs). */
  wsl: boolean;
}

const PCI_VENDORS: Record<string, GpuVendorKey> = { '0x10de': 'nvidia', '0x1002': 'amd', '0x8086': 'intel' };

/** kfd's gfx_target_version (major*10000 + minor*100 + stepping) as a gfx name: 110003 → gfx1103, 90010 → gfx90a. */
export function gfxFromTargetVersion(v: number): string | null {
  if (!Number.isInteger(v) || v <= 0) return null;
  const major = Math.floor(v / 10000);
  const minor = Math.floor(v / 100) % 100;
  const step = v % 100;
  return `gfx${major}${minor}${step.toString(16)}`;
}

/** install_nomad.sh's codename table, for an AMD card whose kfd topology is not readable (lspci device names). */
export function amdGfxFromName(name: string): string | null {
  const n = name;
  if (/Navi 21/i.test(n)) return 'gfx1030';
  if (/Navi 22/i.test(n)) return 'gfx1031';
  if (/Navi 23/i.test(n)) return 'gfx1032';
  if (/Navi 24/i.test(n)) return 'gfx1034';
  if (/Rembrandt/i.test(n)) return 'gfx1035';
  if (/Phoenix[0-9]?|Hawk ?Point ?[0-9]?|Radeon (780M|760M)/i.test(n)) return 'gfx1103';
  if (/Strix Halo/i.test(n)) return 'gfx1151';
  if (/Strix( Point)?/i.test(n)) return 'gfx1150';
  if (/Navi 31/i.test(n)) return 'gfx1100';
  if (/Navi 32/i.test(n)) return 'gfx1101';
  if (/Navi 33/i.test(n)) return 'gfx1102';
  return null;
}

function parseKv(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    const m = line.trim().match(/^(\S+)\s+(\S+)$/);
    if (m) out.set(m[1], m[2]);
  }
  return out;
}

export function detectGpu(probe: GpuProbe): GpuFacts {
  const devices: GpuDevice[] = [];

  // 1. sysfs display devices. card0, card1 ... (connectors are card0-HDMI-A-1 and are skipped).
  for (const card of probe.listDir('/sys/class/drm').filter((c) => /^card\d+$/.test(c)).sort()) {
    const dev = `/sys/class/drm/${card}/device`;
    const vendor = PCI_VENDORS[(probe.readFile(`${dev}/vendor`) ?? '').trim().toLowerCase()];
    if (!vendor) continue;
    const cls = (probe.readFile(`${dev}/class`) ?? '').trim();
    if (cls && !cls.startsWith('0x03')) continue; // not a display controller
    const vramBytes = Number((probe.readFile(`${dev}/mem_info_vram_total`) ?? '').trim());
    const product = (probe.readFile(`${dev}/product_name`) ?? '').trim();
    devices.push({ vendor, name: product || null, vramMB: vramBytes > 0 ? Math.round(vramBytes / 1048576) : null, source: 'sysfs' });
  }

  // 2. nvidia-smi: names and memory for NVIDIA cards (and the only view under WSL2).
  const smi = probe.run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
  if (smi) {
    const cards = smi.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const at = l.lastIndexOf(',');
      const name = (at > 0 ? l.slice(0, at) : l).trim();
      const mb = at > 0 ? Number(l.slice(at + 1).trim()) : NaN;
      return { name: isUnresolvedGpuModel(name) ? null : name, vramMB: Number.isFinite(mb) && mb > 0 ? mb : null };
    });
    const sysNvidia = devices.filter((d) => d.vendor === 'nvidia');
    cards.forEach((c, i) => {
      if (sysNvidia[i]) Object.assign(sysNvidia[i], { name: sysNvidia[i].name ?? c.name, vramMB: sysNvidia[i].vramMB ?? c.vramMB });
      else devices.push({ vendor: 'nvidia', name: c.name, vramMB: c.vramMB, source: 'nvidia-smi' });
    });
  }

  // 3. ROCm: kfd topology nodes with a GPU target (CPU nodes report 0).
  let rocm = false;
  let amdGfx: string | null = null;
  for (const node of probe.listDir('/sys/class/kfd/kfd/topology/nodes').sort((a, b) => Number(a) - Number(b))) {
    const props = parseKv(probe.readFile(`/sys/class/kfd/kfd/topology/nodes/${node}/properties`) ?? '');
    const target = Number(props.get('gfx_target_version') ?? 0);
    if (target > 0) {
      rocm = true;
      amdGfx ??= gfxFromTargetVersion(target);
    }
  }
  if (!amdGfx) {
    for (const d of devices) if (d.vendor === 'amd' && d.name) amdGfx ??= amdGfxFromName(d.name);
  }

  const runtimes = probe.dockerRuntimes();
  const wsl = probe.readFile('/proc/sys/fs/binfmt_misc/WSLInterop') !== null || /microsoft/i.test(probe.readFile('/proc/version') ?? '');
  return { devices, nvidiaToolkit: runtimes === null ? null : runtimes.includes('nvidia'), rocm, amdGfx, wsl };
}

export type Accel = 'nvidia' | 'amd' | 'cpu';

export interface GpuDecision {
  accel: Accel;
  /** HSA_OVERRIDE_GFX_VERSION for an AMD card, when one is needed. */
  hsaOverride: string | null;
  /** Plain sentences for the Machine page: why this choice, and what would change it. */
  notes: string[];
}

/**
 * What apps that can use a GPU get on this machine. use is the profile's gpu.use; manualHsa its
 * gpu.amdHsaOverride. Mirrors DockerService's choices: NVIDIA needs the toolkit, AMD needs ROCm,
 * Intel has no Ollama backend, and everything else runs on the CPU.
 */
export function decideGpu(facts: GpuFacts, use: 'auto' | 'nvidia' | 'amd' | 'none', manualHsa: string | null): GpuDecision {
  const notes: string[] = [];
  const has = (v: GpuVendorKey) => facts.devices.some((d) => d.vendor === v);
  const hsa = (): string | null => {
    if (manualHsa === 'none') return null;
    if (manualHsa && /^\d+\.\d+\.\d+$/.test(manualHsa)) return manualHsa;
    return facts.amdGfx ? mapGfxToHsaOverride(facts.amdGfx) : null;
  };

  if (use === 'none') return { accel: 'cpu', hsaOverride: null, notes: ['The machine profile says to run every app on the CPU.'] };
  if (use === 'nvidia') {
    if (facts.nvidiaToolkit === false) notes.push('The profile picks NVIDIA, but Docker has no nvidia runtime yet: install the NVIDIA Container Toolkit.');
    return { accel: 'nvidia', hsaOverride: null, notes };
  }
  if (use === 'amd') {
    if (!facts.rocm) notes.push('The profile picks AMD, but the ROCm kernel driver does not look loaded (no kfd topology).');
    return { accel: 'amd', hsaOverride: hsa(), notes };
  }

  if (has('nvidia')) {
    if (facts.nvidiaToolkit === false) {
      notes.push('An NVIDIA card is here, but Docker has no nvidia runtime: install the NVIDIA Container Toolkit, then reinstall GPU apps.');
      return { accel: 'cpu', hsaOverride: null, notes };
    }
    if (facts.nvidiaToolkit === null) notes.push('Docker could not be asked about the NVIDIA runtime; going by the card alone.');
    return { accel: 'nvidia', hsaOverride: null, notes };
  }
  if (!facts.devices.length && facts.nvidiaToolkit) {
    // The original's first check: Docker's nvidia runtime. Under WSL2, or in a container without
    // nvidia-smi, the card itself cannot be read, but the runtime says it is there.
    notes.push('Docker has the NVIDIA runtime, though the card itself could not be read here; using it.');
    return { accel: 'nvidia', hsaOverride: null, notes };
  }
  if (has('amd')) {
    if (!facts.rocm) {
      notes.push('An AMD card is here, but the ROCm kernel driver is not loaded (no /dev/kfd), so apps run on the CPU.');
      return { accel: 'cpu', hsaOverride: null, notes };
    }
    const override = hsa();
    if (!facts.amdGfx && manualHsa === null) notes.push('The AMD card\'s gfx target is unknown; ROCm will find it itself. Set gpu.amdHsaOverride if Ollama falls back to the CPU.');
    return { accel: 'amd', hsaOverride: override, notes };
  }
  if (findUnacceleratedGpuVendor(facts.devices) === 'intel') {
    notes.push('Only an Intel GPU is here, and Ollama has no Intel backend, so models run on the CPU.');
  } else if (!facts.devices.length) {
    notes.push('No GPU found; models run on the CPU.');
  }
  return { accel: 'cpu', hsaOverride: null, notes };
}

export { classifyGpuVendor };
