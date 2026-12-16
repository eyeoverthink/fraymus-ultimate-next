// The machine profile: one file with everything that differs from one machine to the next.
//
// In the original these were spread over compose files (model folders and a GPU-lock folder bound
// from drive D through WSL), install_nomad.sh marker files, the admin's KV store (ai.amdHsaOverride,
// ai.ollamaFlashAttention, ai.contextWindow), constants (DEFAULT_OLLAMA_CONTEXT_LENGTH 8192,
// DEFAULT_KEEP_ALIVE 15m) and NOMAD_CONTEXT_OVERRIDES. Here they are one fraymus-machine/1 file,
// checked against its schema, with detection filling in the GPU.

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { totalmem } from 'node:os';
import { assertValid } from '../../contracts/src/index.ts';
import type { MachineProfileFile } from '../../contracts/src/types.ts';
import { decideGpu, detectGpu, type GpuDecision, type GpuFacts, type GpuProbe } from './detect.ts';

export interface MachineProfile {
  schema: 'fraymus-machine/1';
  name: string;
  paths: { data: string; storage: string };
  gpu: { use: 'auto' | 'nvidia' | 'amd' | 'none'; amdHsaOverride: string | null };
  ollama: { contextLength: number; flashAttention: boolean; kvCacheType: 'f16' | 'q8_0' | 'q4_0'; keepAlive: string };
  context: { cap: number | null; overrides: Record<string, number>; cpuRamShare: number };
  /** Step 16: the HTTPS listener for phones and laptops on the local network. */
  lan: { enabled: boolean; port: number; names: string[]; addresses: string[] };
}

/** The defaults: the original's constants, and Linux paths that exist on a fresh machine. */
export const DEFAULT_PROFILE: MachineProfile = {
  schema: 'fraymus-machine/1',
  name: 'this machine',
  paths: { data: '/var/lib/fraymus', storage: '/opt/fraymus/storage' },
  gpu: { use: 'auto', amdHsaOverride: null },
  ollama: { contextLength: 8192, flashAttention: true, kvCacheType: 'q8_0', keepAlive: '15m' },
  context: { cap: null, overrides: {}, cpuRamShare: 0.5 },
  lan: { enabled: false, port: 8443, names: [], addresses: [] },
};

/** A profile file's values over the defaults. The file is checked against fraymus-machine/1 first. */
export function profileFrom(file: unknown, label = 'machine profile'): MachineProfile {
  assertValid('machine', file, label);
  const f = file as MachineProfileFile;
  const d = DEFAULT_PROFILE;
  return {
    schema: 'fraymus-machine/1',
    name: f.name ?? d.name,
    paths: { ...d.paths, ...f.paths },
    gpu: { ...d.gpu, ...f.gpu },
    ollama: { ...d.ollama, ...(f.ollama as Partial<MachineProfile['ollama']>) },
    context: { ...d.context, ...f.context, overrides: { ...(f.context?.overrides ?? {}) } },
    lan: { ...d.lan, ...f.lan, names: [...(f.lan?.names ?? [])], addresses: [...(f.lan?.addresses ?? [])] },
  };
}

/** Reads a profile file; a missing file means the defaults. */
export function loadProfile(path: string | undefined): { profile: MachineProfile; file: string | null } {
  if (!path || !existsSync(path)) return { profile: structuredClone(DEFAULT_PROFILE), file: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`The machine profile ${path} is not valid JSON: ${(e as Error).message}`);
  }
  return { profile: profileFrom(parsed, path), file: path };
}

/** The probe on a real machine. Every source is optional; each call has a short time limit. */
export function systemProbe(opts: { docker?: boolean } = {}): GpuProbe {
  const run = (cmd: string, args: string[]): string | null => {
    try {
      return execFileSync(cmd, args, { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return null;
    }
  };
  return {
    readFile(path) {
      try {
        return readFileSync(path, 'utf8');
      } catch {
        return null;
      }
    },
    listDir(path) {
      try {
        return readdirSync(path);
      } catch {
        return [];
      }
    },
    run,
    dockerRuntimes() {
      if (opts.docker === false) return null;
      const out = run('docker', ['info', '--format', '{{json .Runtimes}}']);
      if (!out) return null;
      try {
        return Object.keys(JSON.parse(out) ?? {});
      } catch {
        return null;
      }
    },
  };
}

export interface Machine {
  profile: MachineProfile;
  /** The profile file it came from, or null for the defaults. */
  file: string | null;
  gpu: GpuFacts;
  decision: GpuDecision;
}

export function resolveMachine(profile: MachineProfile, facts: GpuFacts, file: string | null = null): Machine {
  return { profile, file, gpu: facts, decision: decideGpu(facts, profile.gpu.use, profile.gpu.amdHsaOverride) };
}

/** Load the profile and detect the hardware in one go. */
export function loadMachine(path: string | undefined, probe: GpuProbe = systemProbe()): Machine {
  const { profile, file } = loadProfile(path);
  return resolveMachine(profile, detectGpu(probe), file);
}

/**
 * The env Ollama gets on this machine: DockerService's ollamaEnv, with every value from the profile.
 * OLLAMA_NO_CLOUD always; flash attention and the quantized KV cache together (q8_0 needs flash
 * attention); the context floor; on AMD the HSA override when the card needs one and
 * OLLAMA_IGPU_ENABLE (a no-op on discrete cards, needed for APUs).
 */
export function ollamaEnv(m: Machine): Record<string, string> {
  const o = m.profile.ollama;
  const env: Record<string, string> = { OLLAMA_NO_CLOUD: '1' };
  if (o.flashAttention) {
    env.OLLAMA_FLASH_ATTENTION = '1';
    env.OLLAMA_KV_CACHE_TYPE = o.kvCacheType;
  }
  env.OLLAMA_CONTEXT_LENGTH = String(o.contextLength);
  env.OLLAMA_KEEP_ALIVE = o.keepAlive;
  if (m.decision.accel === 'amd') {
    if (m.decision.hsaOverride) env.HSA_OVERRIDE_GFX_VERSION = m.decision.hsaOverride;
    env.OLLAMA_IGPU_ENABLE = '1';
  }
  return env;
}

/** Memory a model may use: the largest card's memory on a GPU, else the profile's share of RAM. */
export function inferenceBytes(m: Machine, ram = totalmem()): number {
  if (m.decision.accel !== 'cpu') {
    const vram = Math.max(0, ...m.gpu.devices.filter((d) => d.vendor === m.decision.accel).map((d) => d.vramMB ?? 0));
    if (vram > 0) return vram * 1048576;
  }
  return Math.floor(ram * m.profile.context.cpuRamShare);
}

/** What the installer needs to render an app for this machine. */
export interface ComposeMachine {
  accel: 'nvidia' | 'amd' | 'cpu';
  ollamaEnv: Record<string, string>;
}

export function composeMachine(m: Machine): ComposeMachine {
  return { accel: m.decision.accel, ollamaEnv: ollamaEnv(m) };
}

/** A short public summary (no file contents beyond the profile itself). */
export function describeMachine(m: Machine) {
  return {
    profile: m.profile,
    file: m.file,
    gpu: { devices: m.gpu.devices, nvidiaToolkit: m.gpu.nvidiaToolkit, rocm: m.gpu.rocm, amdGfx: m.gpu.amdGfx, wsl: m.gpu.wsl },
    accel: m.decision.accel,
    hsaOverride: m.decision.hsaOverride,
    notes: m.decision.notes,
    ollamaEnv: ollamaEnv(m),
  };
}
