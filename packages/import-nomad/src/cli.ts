// Usage: node packages/import-nomad/src/cli.ts <fraymus-ultimate checkout> [out dir]
// Reads the built-in app list, writes one fraymus-app/1 manifest per app, and checks each one
// converts back with no differences. Exits non-zero on any schema error or difference.

import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { assertValid } from '../../contracts/src/validate.ts';
import { extractSeedRows, SEEDER_PATH } from './extract.ts';
import { rowToManifest, manifestToRow, diffRows } from './convert.ts';
import { withAdditions } from './additions.ts';

const [src, outArg] = process.argv.slice(2);
if (!src) {
  console.error('usage: node packages/import-nomad/src/cli.ts <fraymus-ultimate checkout> [out dir]');
  process.exit(2);
}
const dir = resolve(src);
const out = resolve(outArg ?? 'catalog/apps');

function commitOf(path: string): string {
  const pinned = join(path, 'COMMIT');
  if (existsSync(pinned)) return readFileSync(pinned, 'utf8').trim();
  return execFileSync('git', ['-C', path, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

const origin = { repo: 'eyeoverthink/fraymus-ultimate', commit: commitOf(dir), path: SEEDER_PATH };
const rows = extractSeedRows(dir);
mkdirSync(out, { recursive: true });
let problems = 0;
for (const row of rows) {
  const manifest = rowToManifest(row, origin);
  assertValid('app', manifest, `app ${manifest.id}`);
  const diffs = diffRows(row, manifestToRow(manifest));
  for (const d of diffs) {
    problems++;
    console.error(`DIFF ${d.app}.${d.field}: ${JSON.stringify(d.original)} -> ${JSON.stringify(d.roundTrip)}`);
  }
  const full = withAdditions(manifest);
  assertValid('app', full, `app ${manifest.id} with its additions`);
  writeFileSync(join(out, `${manifest.id}.json`), JSON.stringify(full, null, 2) + '\n');
}
console.log(`${rows.length} apps from ${origin.repo}@${origin.commit.slice(0, 7)} -> ${out}; ${problems} differences`);
process.exit(problems ? 1 : 0);
