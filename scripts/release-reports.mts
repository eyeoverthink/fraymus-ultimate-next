// Writes a release's bill of materials and licence report:
//   npm run release:reports -- [--out release] [--image-sbom core=sbom-core.cdx.json ...] [--cargo-metadata desktop.json] [--verify-licence-files]
// --image-sbom adds the packages of a built image (CycloneDX, as syft writes it), so the base images'
// own packages (BusyBox and the rest) are in the report too; CI passes the SBOMs of both images.
// --cargo-metadata adds the desktop app's Rust crates (cargo metadata --format-version 1 --locked, in desktop/src-tauri).
// --verify-licence-files fetches each catalog app's licence file again and fails when one changed.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cycloneDx, inventory, isGplFamily, licenceReport, loadLicenceTable, repoVersion } from '../packages/release/src/index.ts';

const repo = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : join(repo, 'release');
const sboms = args.flatMap((a, i) => (a === '--image-sbom' ? [args[i + 1]] : [])).map((s) => {
  const [image, file] = s.split('=');
  return { image, json: readFileSync(file, 'utf8') };
});

if (args.includes('--verify-licence-files')) {
  const table = loadLicenceTable(repo);
  let changed = 0;
  for (const [id, entries] of Object.entries(table.apps)) {
    for (const e of entries) {
      if (!e.licenceFile || !e.sha256) continue;
      const r = await fetch(e.licenceFile);
      const sha = r.ok ? createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex') : `HTTP ${r.status}`;
      if (sha !== e.sha256) {
        changed++;
        console.error(`${id}: ${e.what}: the licence file changed (${e.licenceFile}); read it and update catalog/licences.json`);
      }
    }
  }
  if (changed) process.exit(1);
  console.log('Every catalog licence file is as recorded.');
}

const version = repoVersion(repo);
const cargo = args.includes('--cargo-metadata') ? readFileSync(args[args.indexOf('--cargo-metadata') + 1], 'utf8') : undefined;
const parts = inventory(repo, sboms, cargo);
mkdirSync(out, { recursive: true });
const bom = cycloneDx(parts, { version, serial: `urn:uuid:${randomUUID()}`, timestamp: new Date().toISOString() });
writeFileSync(join(out, 'sbom.cdx.json'), JSON.stringify(bom, null, 2) + '\n');
writeFileSync(join(out, 'licences.md'), licenceReport(parts, { version, repo, checked: loadLicenceTable(repo).checked }));
writeFileSync(join(out, 'licences.json'), JSON.stringify(parts, null, 2) + '\n');
const gpl = parts.filter((p) => isGplFamily(p.spdx));
console.log(`Wrote ${out}/sbom.cdx.json (${bom.components.length} components), licences.md and licences.json; ${gpl.length} GPL or AGPL parts listed.`);
