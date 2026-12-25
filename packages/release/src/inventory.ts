// What a release of the box is made of, for its bill of materials and its licence report (step 15):
// the npm packages (from package-lock.json, split into what runs in the core and installer images,
// what is bundled into the web shell, and what only builds and tests), the base images (from the
// Dockerfile, pinned by digest), code carried in the repo, tools the media app calls, and the apps
// the catalog installs (catalog/licences.json, read from each project's own licence file).

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AppManifest } from '../../contracts/src/types.ts';

export type Where = 'core image' | 'web shell bundle' | 'build and test only' | 'base image' | 'in the repo' | 'host tool' | 'catalog app' | 'desktop app';

export interface Part {
  name: string;
  version: string | null;
  spdx: string;
  where: Where;
  /** Package URL for the SBOM (pkg:npm/..., pkg:docker/...). */
  purl: string | null;
  note?: string;
  source?: string | null;
}

interface LockPackage {
  version?: string;
  license?: string;
  dev?: boolean;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

const npmName = (key: string) => key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
const npmPurl = (name: string, version: string) => `pkg:npm/${name.startsWith('@') ? `%40${name.slice(1)}` : name}@${version}`;

/** Packages reachable from some roots, following the lockfile's dependency lists (hoisted layout). */
function reachable(packages: Record<string, LockPackage>, roots: string[]): Set<string> {
  const seen = new Set<string>();
  const find = (name: string, from: string): string | null => {
    // Node's lookup: nested node_modules first, then up the tree.
    let base = from;
    for (;;) {
      const key = `${base ? `${base}/` : ''}node_modules/${name}`;
      if (packages[key]) return key;
      if (!base) return null;
      const at = base.lastIndexOf('/node_modules/');
      base = at < 0 ? '' : base.slice(0, at);
    }
  };
  const visit = (key: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    const p = packages[key];
    for (const dep of Object.keys({ ...p.dependencies, ...p.optionalDependencies, ...p.peerDependencies })) {
      const k = find(dep, key);
      if (k) visit(k);
    }
  };
  for (const r of roots) {
    const k = find(r, '');
    if (k) visit(k);
  }
  return seen;
}

export function npmParts(repo: string): Part[] {
  const lock = JSON.parse(readFileSync(join(repo, 'package-lock.json'), 'utf8')) as { packages: Record<string, LockPackage> };
  const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
  const runtime = reachable(lock.packages, Object.keys(pkg.dependencies ?? {}));
  const web = reachable(lock.packages, ['react', 'react-dom']);
  return Object.entries(lock.packages)
    .filter(([key]) => key.includes('node_modules/'))
    .map(([key, p]) => {
      const name = npmName(key);
      const version = p.version ?? '0.0.0';
      const where: Where = runtime.has(key) ? 'core image' : web.has(key) ? 'web shell bundle' : 'build and test only';
      return { name, version, spdx: p.license ?? 'NOASSERTION', where, purl: npmPurl(name, version) };
    });
}

/** The base images the Dockerfile builds from, pinned by digest. */
export function baseImageParts(repo: string): Part[] {
  const text = readFileSync(join(repo, 'Dockerfile'), 'utf8');
  const known: Record<string, { spdx: string; note: string }> = {
    node: { spdx: 'MIT', note: 'Node.js on Alpine Linux. Alpine\'s own packages, BusyBox (GPL-2.0-only) among them, are listed by package in the image SBOMs a release carries.' },
    docker: { spdx: 'Apache-2.0', note: 'Only the docker binary is copied from it.' },
    'docker/compose-bin': { spdx: 'Apache-2.0', note: 'Only the compose plugin binary is copied from it.' },
  };
  return [...text.matchAll(/^ARG \w+_IMAGE=(\S+)/gm)].map((m) => {
    const ref = m[1];
    const [nameTag, digest] = ref.split('@');
    const [name, tag] = nameTag.split(':');
    const k = known[name] ?? { spdx: 'NOASSERTION', note: '' };
    return { name, version: tag ?? null, spdx: k.spdx, where: 'base image', purl: `pkg:docker/${name.includes('/') ? name : `library/${name}`}@${digest}`, note: k.note, source: ref };
  });
}

/** Code carried in the repo that is not this project's own (see NOTICE and CHANGES.md). */
export function carriedParts(repo: string): Part[] {
  const scott = JSON.parse(readFileSync(join(repo, 'packages/core/vendor/scott-os/VERSION.json'), 'utf8')) as { commit?: string; version?: string };
  return [
    { name: 'Project NOMAD / Fraymus Ultimate (ported files)', version: '0cd5dbf', spdx: 'Apache-2.0', where: 'in the repo', purl: null, note: 'Listed file by file in CHANGES.md.' },
    { name: 'Scott OS component (vendored)', version: scott.commit ?? scott.version ?? null, spdx: 'NOASSERTION', where: 'in the repo', purl: null, note: 'The owner\'s own project (eyeoverthink/Scott-OS-v1).' },
    { name: 'Fonts in scott-os-fonts.css', version: null, spdx: 'OFL-1.1', where: 'in the repo', purl: null },
    { name: 'Barlow and Barlow Condensed (packages/web/src/look/fonts)', version: null, spdx: 'OFL-1.1', where: 'in the repo', purl: null },
    { name: 'stopword (English list)', version: '3.1.5', spdx: 'MIT', where: 'in the repo', purl: 'pkg:npm/stopword@3.1.5' },
  ];
}

/** Programs the Ouroboros media app runs on the machine it runs on; not inside the box's images. */
export function hostToolParts(): Part[] {
  return [
    { name: 'FFmpeg', version: null, spdx: 'LGPL-2.1-or-later OR GPL-2.0-or-later', where: 'host tool', purl: null, note: 'Which one depends on how the FFmpeg on that machine was built.' },
    { name: 'espeak-ng', version: null, spdx: 'GPL-3.0-or-later', where: 'host tool', purl: null, note: 'One of the narration voices; called as a program.' },
    { name: 'Pillow', version: null, spdx: 'MIT-CMU', where: 'host tool', purl: 'pkg:pypi/pillow', note: 'Python library the media app imports.' },
  ];
}

interface LicenceTable {
  checked: string;
  apps: Record<string, { what: string; project: string | null; spdx: string; licenceFile?: string | null; sha256?: string }[]>;
}

export function catalogManifests(repo: string): AppManifest[] {
  const apps = readdirSync(join(repo, 'catalog/apps')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(repo, 'catalog/apps', f), 'utf8')) as AppManifest);
  const members = readdirSync(join(repo, 'catalog/stacks')).filter((f) => f.endsWith('.json')).flatMap((f) => (JSON.parse(readFileSync(join(repo, 'catalog/stacks', f), 'utf8')) as { members: AppManifest[] }).members);
  return [...apps, ...members];
}

export function loadLicenceTable(repo: string): LicenceTable {
  return JSON.parse(readFileSync(join(repo, 'catalog/licences.json'), 'utf8')) as LicenceTable;
}

/** docker image reference → purl (the tag stays as the version when there is no digest). */
export function imagePurl(image: string): string {
  const [nameTag, digest] = image.split('@');
  const lastSlash = nameTag.lastIndexOf('/');
  const colon = nameTag.indexOf(':', lastSlash + 1);
  const name = colon < 0 ? nameTag : nameTag.slice(0, colon);
  const tag = colon < 0 ? 'latest' : nameTag.slice(colon + 1);
  const full = name.includes('/') ? name : `library/${name}`;
  return `pkg:docker/${full}@${digest ?? tag}`;
}

export function catalogParts(repo: string): Part[] {
  const table = loadLicenceTable(repo);
  const out: Part[] = [];
  for (const m of catalogManifests(repo)) {
    const entries = table.apps[m.id];
    if (!entries?.length) {
      out.push({ name: m.id, version: null, spdx: 'NOASSERTION', where: 'catalog app', purl: imagePurl(m.image), note: 'Not in catalog/licences.json.', source: m.image });
      continue;
    }
    entries.forEach((e, i) =>
      out.push({ name: `${m.id}: ${e.what}`, version: null, spdx: e.spdx, where: 'catalog app', purl: i === 0 ? imagePurl(m.image) : null, source: e.licenceFile ?? e.project }),
    );
  }
  return out;
}

/** Packages from image SBOMs (CycloneDX, as syft writes them), so the base images' own packages count too. */
export function imageSbomParts(files: { image: string; json: string }[]): Part[] {
  const out: Part[] = [];
  for (const f of files) {
    const bom = JSON.parse(f.json) as { components?: { name: string; version?: string; purl?: string; licenses?: { license?: { id?: string; name?: string }; expression?: string }[] }[] };
    for (const c of bom.components ?? []) {
      const ids = (c.licenses ?? []).map((l) => l.expression ?? l.license?.id ?? l.license?.name).filter(Boolean) as string[];
      out.push({ name: `${f.image}: ${c.name}`, version: c.version ?? null, spdx: ids.length ? ids.join(' AND ') : 'NOASSERTION', where: 'base image', purl: c.purl ?? null });
    }
  }
  return out;
}

/**
 * The Rust crates built into the desktop app (step 16), from `cargo metadata --format-version 1 --locked`
 * run in desktop/src-tauri: each with the licence its Cargo.toml declares ("MIT/Apache-2.0" read as OR).
 * The app itself is left out (it is this project).
 */
export function cargoParts(metadataJson: string): Part[] {
  const meta = JSON.parse(metadataJson) as {
    packages: { id: string; name: string; version: string; license?: string | null; source?: string | null; repository?: string | null }[];
    resolve?: { nodes: { id: string }[]; root?: string | null } | null;
    workspace_members?: string[];
  };
  const own = new Set(meta.workspace_members ?? []);
  const used = meta.resolve ? new Set(meta.resolve.nodes.map((n) => n.id)) : null;
  return meta.packages
    .filter((p) => !own.has(p.id) && (!used || used.has(p.id)))
    .map((p) => ({
      name: p.name,
      version: p.version,
      spdx: p.license ? p.license.replace(/\s*\/\s*/g, ' OR ') : 'NOASSERTION',
      where: 'desktop app' as const,
      purl: `pkg:cargo/${p.name}@${p.version}`,
      source: p.repository ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

export function inventory(repo: string, imageSboms: { image: string; json: string }[] = [], cargoMetadata?: string): Part[] {
  return [
    ...carriedParts(repo), ...baseImageParts(repo), ...npmParts(repo), ...hostToolParts(), ...catalogParts(repo), ...imageSbomParts(imageSboms),
    ...(cargoMetadata ? cargoParts(cargoMetadata) : []),
  ];
}

/** Copyleft or source-available terms the owner should know about before publishing: GPL, AGPL, LGPL, MPL, SSPL, Mulan PSL. */
const COPYLEFT_TERMS = /\b(A?GPL|LGPL|MPL|SSPL|MulanPSL|EUPL|CDDL|OSL)\b/i;
const GPL_TERMS = /\b(A?GPL|LGPL)\b/i;
/** An "A OR B" licence binds only if every choice does: "MIT OR Apache-2.0 OR LGPL-2.1-or-later" can be taken as MIT. */
const binds = (re: RegExp) => (spdx: string) => spdx.split(/\s+OR\s+/i).every((choice) => re.test(choice));
export const COPYLEFT = { test: binds(COPYLEFT_TERMS) };
export const isGplFamily = binds(GPL_TERMS);
