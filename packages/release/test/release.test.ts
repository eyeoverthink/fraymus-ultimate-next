// Step 15: the bill of materials and the licence report, and that the images carry what they need.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cargoParts, catalogManifests, cycloneDx, imagePurl, inventory, isGplFamily, licenceReport, loadLicenceTable, npmParts,
} from '../src/index.ts';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const meta = { version: '0.0.0-test', serial: 'urn:uuid:00000000-0000-4000-8000-000000000000', timestamp: '2026-12-16T00:00:00.000Z' };

test('every app and stack member the catalog installs has its licence, read from its own licence file', () => {
  const table = loadLicenceTable(repo);
  for (const m of catalogManifests(repo)) {
    const entries = table.apps[m.id];
    assert.ok(entries?.length, `${m.id} is missing from catalog/licences.json`);
    for (const e of entries) {
      assert.match(e.spdx, /^[A-Za-z0-9.+-]+( (OR|AND) [A-Za-z0-9.+-]+)*$/, `${m.id}: ${e.spdx}`);
      if (e.spdx !== 'NOASSERTION' && e.project) assert.ok(e.licenceFile && /^[0-9a-f]{64}$/.test(e.sha256 ?? ''), `${m.id}: ${e.what} has no licence file recorded`);
    }
  }
  // No entry for an app that is not in the catalog any more.
  const ids = new Set(catalogManifests(repo).map((m) => m.id));
  assert.deepEqual(Object.keys(table.apps).filter((id) => !ids.has(id)), []);
});

test('the licence report lists every GPL and AGPL part, from the catalog, the host tools and the images', () => {
  // A stand-in image SBOM, as syft writes one: BusyBox is GPL-2.0 inside the Alpine base.
  const imageSbom = JSON.stringify({
    bomFormat: 'CycloneDX', specVersion: '1.5',
    components: [
      { name: 'busybox', version: '1.37.0-r12', purl: 'pkg:apk/alpine/busybox@1.37.0-r12', licenses: [{ license: { id: 'GPL-2.0-only' } }] },
      { name: 'musl', version: '1.2.5-r10', purl: 'pkg:apk/alpine/musl@1.2.5-r10', licenses: [{ license: { id: 'MIT' } }] },
    ],
  });
  const parts = inventory(repo, [{ image: 'core', json: imageSbom }]);
  const report = licenceReport(parts, { version: meta.version, repo, checked: '2026-12-16' });
  const section = report.slice(report.indexOf('## GPL and AGPL parts'), report.indexOf('## Other copyleft'));
  const gpl = parts.filter((p) => isGplFamily(p.spdx));
  assert.ok(gpl.length >= 12);
  for (const p of gpl) assert.ok(section.includes(`| ${p.name} |`), `${p.name} (${p.spdx}) is not in the GPL and AGPL section`);
  for (const name of ['Vaultwarden', 'Homebox', 'Jellyfin', 'kiwix-serve', 'Calibre-Web', 'ComfyUI', 'espeak-ng', 'core: busybox']) assert.match(section, new RegExp(name), name);
  assert.doesNotMatch(section, /musl/);
  // Every AGPL entry in the table is there by name.
  for (const [id, entries] of Object.entries(loadLicenceTable(repo).apps)) for (const e of entries) if (/AGPL/.test(e.spdx)) assert.ok(section.includes(`${id}: ${e.what}`), id);
  // Not GPL, but worth knowing: SSPL, MPL and Mulan PSL are in their own section; unknown ones are listed.
  const other = report.slice(report.indexOf('## Other copyleft'), report.indexOf('## Licence not known'));
  for (const name of ['Browserless', 'Bergamot', 'comfyui-boot']) assert.match(other, new RegExp(name), name);
  assert.match(report.slice(report.indexOf('## Licence not known')), /MeshCore Web/);
});

test('the bill of materials: every npm package once, every image by its digest or tag, the web shell\'s React', () => {
  const parts = inventory(repo);
  const bom = cycloneDx(parts, meta);
  assert.equal(bom.bomFormat, 'CycloneDX');
  assert.equal(bom.specVersion, '1.5');
  const purls = bom.components.map((c) => c.purl).filter(Boolean) as string[];
  assert.equal(new Set(purls).size, purls.length, 'no duplicates');
  const lock = JSON.parse(readFileSync(join(repo, 'package-lock.json'), 'utf8')).packages as Record<string, { version: string }>;
  for (const [key, p] of Object.entries(lock)) {
    if (!key.includes('node_modules/')) continue;
    const name = key.slice(key.lastIndexOf('node_modules/') + 13);
    assert.ok(purls.some((u) => u.startsWith('pkg:npm/') && decodeURIComponent(u).endsWith(`/${name}@${p.version}`) || u === `pkg:npm/${name.replace('@', '%40')}@${p.version}`), `${name}@${p.version}`);
  }
  for (const m of catalogManifests(repo)) assert.ok(purls.includes(imagePurl(m.image)), m.image);
  for (const c of bom.components.filter((c) => c.properties.some((x) => x.value === 'base image'))) assert.match(c.purl!, /@sha256:[0-9a-f]{64}$/);
  const npm = npmParts(repo);
  assert.equal(npm.find((p) => p.name === 'ajv')!.where, 'core image');
  assert.equal(npm.find((p) => p.name === 'react')!.where, 'web shell bundle');
  assert.equal(npm.find((p) => p.name === 'typescript')!.where, 'build and test only');
  assert.equal(imagePurl('qdrant/qdrant:v1.16'), 'pkg:docker/library/qdrant/qdrant@v1.16'.replace('library/qdrant/', 'qdrant/'));
  assert.equal(imagePurl('ollama/ollama:0.33.3'), 'pkg:docker/ollama/ollama@0.33.3');
});

// The images install only package.json's "dependencies" (npm ci --omit=dev). Everything the core and
// the installer load at run time must be a built-in or one of those, or the image starts broken.
test('the core and installer load only built-in modules and the packages the images install', () => {
  const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
  const allowed = new Set(Object.keys(pkg.dependencies));
  const builtins = new Set(builtinModules);
  const seen = new Set<string>();
  const bare: string[] = [];
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const specs = [...text.matchAll(/(?:^|[\s;])(?:import|export)\s+(?!type\b)(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|createRequire\([^)]*\)\(\s*['"]([^'"]+)['"]\s*\)/gm)].map((m) => m[1] ?? m[2] ?? m[3]);
    for (const s of specs) {
      if (s.startsWith('.')) {
        const target = resolve(dirname(file), s);
        if (statSync(target, { throwIfNoEntry: false })?.isFile()) visit(target);
      } else if (!s.startsWith('node:') && !builtins.has(s)) bare.push(`${s} (from ${file.slice(repo.length)})`);
    }
  };
  for (const entry of ['packages/core/src/main.ts', 'packages/installer/src/main.ts', 'scripts/import-install.mts', 'scripts/machine.mts']) visit(join(repo, entry));
  for (const f of readdirSync(join(repo, 'providers'), { recursive: true }) as string[]) if (f.endsWith('.mjs')) visit(join(repo, 'providers', f));
  assert.ok(seen.size > 40, `only ${seen.size} files followed`);
  const pkgName = (s: string) => (s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.split('/')[0]);
  assert.deepEqual(bare.filter((b) => !allowed.has(pkgName(b.split(' ')[0]))), []);
});

test('step 16: the desktop app\'s Rust crates are in the bill of materials, and a licence with a permissive choice does not bind', () => {
  const meta = JSON.stringify({
    workspace_members: ['path+file:///x/desktop/src-tauri#fraymus-desktop@0.1.0'],
    packages: [
      { id: 'path+file:///x/desktop/src-tauri#fraymus-desktop@0.1.0', name: 'fraymus-desktop', version: '0.1.0', license: 'Apache-2.0' },
      { id: 'registry+https://github.com/rust-lang/crates.io-index#tauri@2.9.0', name: 'tauri', version: '2.9.0', license: 'Apache-2.0 OR MIT', repository: 'https://github.com/tauri-apps/tauri' },
      { id: 'registry+https://github.com/rust-lang/crates.io-index#old@1.0.0', name: 'old', version: '1.0.0', license: 'MIT/Apache-2.0' },
      { id: 'registry+https://github.com/rust-lang/crates.io-index#r-efi@5.3.0', name: 'r-efi', version: '5.3.0', license: 'MIT OR Apache-2.0 OR LGPL-2.1-or-later' },
      { id: 'registry+https://github.com/rust-lang/crates.io-index#cssparser@0.38.0', name: 'cssparser', version: '0.38.0', license: 'MPL-2.0' },
      { id: 'registry+https://github.com/rust-lang/crates.io-index#unused@1.0.0', name: 'unused', version: '1.0.0', license: 'GPL-3.0-only' },
    ],
    resolve: { nodes: ['fraymus-desktop@0.1.0', 'tauri@2.9.0', 'old@1.0.0', 'r-efi@5.3.0', 'cssparser@0.38.0'].map((n) => ({ id: `${n.startsWith('fraymus') ? 'path+file:///x/desktop/src-tauri' : 'registry+https://github.com/rust-lang/crates.io-index'}#${n}` })) },
  });
  const parts = cargoParts(meta);
  assert.deepEqual(parts.map((p) => p.name), ['cssparser', 'old', 'r-efi', 'tauri'], 'the app itself and crates not in the build are left out');
  assert.equal(parts.find((p) => p.name === 'old')!.spdx, 'MIT OR Apache-2.0');
  assert.equal(parts.find((p) => p.name === 'tauri')!.purl, 'pkg:cargo/tauri@2.9.0');
  assert.equal(isGplFamily('MIT OR Apache-2.0 OR LGPL-2.1-or-later'), false);
  assert.equal(isGplFamily('LGPL-2.1-or-later OR GPL-2.0-or-later'), true);
  const report = licenceReport(parts, { version: meta.length ? '0.0.0-test' : '', repo, checked: '2026-12-16' });
  assert.match(report, /## Rust crates built into the desktop app \(desktop\/src-tauri\) \(4\)/);
  assert.match(report, /## Other copyleft or source-available terms[\s\S]*\| cssparser \| 0\.38\.0 \| MPL-2\.0/);
  assert.doesNotMatch(report.split('## Other copyleft')[0], /r-efi/);
  // The real lockfile: every crate the desktop app builds is pinned with a checksum.
  const lock = readFileSync(join(repo, 'desktop/src-tauri/Cargo.lock'), 'utf8');
  const crates = lock.split('[[package]]').slice(1);
  assert.ok(crates.length > 100);
  for (const c of crates) if (/source = "registry/.test(c)) assert.match(c, /checksum = "[0-9a-f]{64}"/, c.slice(0, 80));
});
