// The catalog on disk: catalog/apps/*.json (one fraymus-app/1 each) and catalog/stacks/*.json
// (one fraymus-stack/1 each, members inline). Checked when the core starts.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppManifest, StackManifest } from '../../contracts/src/types.ts';
import { assertValid } from '../../contracts/src/validate.ts';

export interface Catalog {
  /** The single apps (Fraymus Ultimate's seeded services). */
  apps: AppManifest[];
  stacks: StackManifest[];
  /** Every installable app by id: the single apps and every stack member. */
  byId: Map<string, AppManifest>;
}

const SECRET_REF = /\$\{secret:([A-Z][A-Z0-9_]*)\}/g;

/** Names of the secrets an app's env refers to. */
export function secretRefs(m: AppManifest): string[] {
  const names = new Set<string>();
  for (const e of m.env) for (const [, n] of e.value.matchAll(SECRET_REF)) names.add(n);
  return [...names];
}

/** Secrets are shared by a stack, or belong to the app alone. */
export const secretScope = (m: AppManifest) => m.stack ?? m.id;

export function fillSecrets(m: AppManifest, values: Map<string, string>): AppManifest {
  return { ...m, env: m.env.map((e) => ({ name: e.name, value: e.value.replace(SECRET_REF, (_, n: string) => values.get(n) ?? '') })) };
}

function readJsonDir(dir: string): [string, unknown][] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => [f, JSON.parse(readFileSync(join(dir, f), 'utf8'))]);
}

export function loadCatalog(dir: string): AppManifest[] {
  return readJsonDir(dir).map(([f, m]) => {
    assertValid('app', m, `catalog/${f}`);
    return m as AppManifest;
  });
}

/** Loads apps and stacks, and checks what a schema can't: unique ids, declared secrets, dependencies. */
export function loadFullCatalog(appsDir: string, stacksDir: string): Catalog {
  const apps = loadCatalog(appsDir);
  const stacks = readJsonDir(stacksDir).map(([f, s]) => {
    assertValid('stack', s, `catalog/stacks/${f}`);
    return s as StackManifest;
  });
  const byId = new Map<string, AppManifest>();
  const problems: string[] = [];
  const add = (m: AppManifest, where: string) => {
    if (byId.has(m.id)) problems.push(`${where}: app id ${m.id} is used twice`);
    byId.set(m.id, m);
  };
  for (const a of apps) {
    if (a.stack) problems.push(`catalog/apps: ${a.id} names a stack; stack members live in their stack file`);
    add(a, 'catalog/apps');
  }
  for (const s of stacks) {
    s.members.forEach((m, i) => {
      if (m.stack !== s.id) problems.push(`stack ${s.id}: member ${m.id} must have stack "${s.id}"`);
      if (m.dependsOn && !s.members.slice(0, i).some((x) => x.id === m.dependsOn) && !apps.some((a) => a.id === m.dependsOn)) {
        problems.push(`stack ${s.id}: ${m.id} depends on ${m.dependsOn}, which must be an earlier member or a catalog app`);
      }
      add(m, `stack ${s.id}`);
    });
  }
  for (const m of byId.values()) {
    const declared = new Set((m.secrets ?? []).map((x) => x.name));
    for (const n of secretRefs(m)) if (!declared.has(n)) problems.push(`${m.id}: env refers to secret ${n}, which it does not declare`);
    if (m.dependsOn && !byId.has(m.dependsOn)) problems.push(`${m.id}: depends on ${m.dependsOn}, which is not in the catalog`);
  }
  // A secret shared in a stack must be declared the same way by every member that declares it.
  for (const s of stacks) {
    const seen = new Map<string, string>();
    for (const m of s.members) for (const x of m.secrets ?? []) {
      const sig = `${x.generate}/${x.optional}`;
      if (seen.has(x.name) && seen.get(x.name) !== sig) problems.push(`stack ${s.id}: secret ${x.name} is declared two different ways`);
      seen.set(x.name, sig);
    }
  }
  if (problems.length) throw new Error(`The catalog has problems:\n  ${problems.join('\n  ')}`);
  return { apps, stacks, byId };
}
