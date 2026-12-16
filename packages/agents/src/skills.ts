// Skills from the agent-exam-platform registry.
//
// The original loaded any SKILL.md in the workspace. Here a skill is offered to an agent only when
// the registry (registry/registry.json, the platform's "single source of truth") lists it as an
// active component whose artifact_hash is the SHA-256 of the SKILL.md bytes on disk, and whose
// verification records a gate PASS. A skill edited after it passed no longer matches its hash, so
// it drops out until it is registered again.

import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatter, SKILL_NAME_RE, type Skill } from './tools/maestro_skills.ts';
import type { ToolHandler } from './tools/agent_loop.ts';

export type RegistryComponent = {
  id: string;
  version: string;
  artifact_hash: string;
  status?: string;
  manifest?: Record<string, unknown>;
  verification?: Record<string, any>;
};

export type SkillCheck = { name: string; ok: boolean; reason: string; version?: string; sha256?: string };

const hexOf = (h: string) => {
  const s = h.trim().toLowerCase().replace(/^sha256:/, '');
  return /^[0-9a-f]{64}$/.test(s) ? s : null;
};

/** A component's verification counts as passed when it records a PASS from the gate. */
export function passedGate(v: Record<string, any> | undefined): boolean {
  if (!v) return false;
  return v.pass === true || v.verdict === 'PASS' || (typeof v.gate_pass_id === 'string' && v.gate_pass_id.length > 0);
}

export class SkillRegistry {
  readonly skillsDir: string;
  readonly registryFile: string;

  constructor(opts: { skillsDir: string; registryFile: string }) {
    this.skillsDir = opts.skillsDir;
    this.registryFile = opts.registryFile;
  }

  private components(): RegistryComponent[] {
    if (!existsSync(this.registryFile)) return [];
    const reg = JSON.parse(readFileSync(this.registryFile, 'utf8')) as { components?: RegistryComponent[] };
    return Array.isArray(reg.components) ? reg.components : [];
  }

  /** Why each named skill is or isn't usable. */
  check(name: string): SkillCheck {
    if (!SKILL_NAME_RE.test(name)) return { name, ok: false, reason: 'not a skill name' };
    const file = join(this.skillsDir, name, 'SKILL.md');
    if (!existsSync(file)) return { name, ok: false, reason: 'no SKILL.md' };
    const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
    const entries = this.components().filter((c) => c.id === name && (c.status ?? 'active') === 'active');
    if (!entries.length) return { name, ok: false, reason: 'not in the registry', sha256 };
    const match = entries.find((c) => hexOf(c.artifact_hash) === sha256);
    if (!match) return { name, ok: false, reason: 'SKILL.md changed since it was registered', sha256 };
    if (!passedGate(match.verification)) return { name, ok: false, reason: 'no gate PASS recorded', sha256, version: match.version };
    return { name, ok: true, reason: 'registered and passed', sha256, version: match.version };
  }

  /** The usable skills, read from disk. */
  list(): Skill[] {
    const names = [...new Set(this.components().map((c) => c.id))].sort();
    const out: Skill[] = [];
    for (const name of names) {
      const c = this.check(name);
      if (!c.ok) continue;
      const text = readFileSync(join(this.skillsDir, name, 'SKILL.md'), 'utf8');
      const fm = parseFrontmatter(text);
      out.push({ name, description: fm.description ?? '', text, sha256: c.sha256!, bytes: Buffer.byteLength(text) });
    }
    return out;
  }

  read(name: string): Skill | null {
    return this.list().find((s) => s.name === name) ?? null;
  }

  /** read_skill for agents: only registered, passed, unchanged skills. */
  tool(): ToolHandler {
    return async (args) => {
      const name = String(args.name ?? '').trim();
      const c = this.check(name);
      if (!c.ok) return { ok: false, content: `Skill "${name}" can't be used: ${c.reason}.`, summary: `skill ${name}: ${c.reason}` };
      const s = this.read(name)!;
      return { ok: true, content: s.text, summary: `read skill ${name}@${c.version} (${s.sha256.slice(0, 12)})` };
    };
  }
}
