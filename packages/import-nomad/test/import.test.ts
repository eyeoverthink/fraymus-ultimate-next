import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from '../../contracts/src/index.ts';
import { extractSeedRows, rowToManifest, manifestToRow, diffRows, withAdditions, STORAGE_TOKEN, SEEDER_PATH } from '../src/index.ts';

const fixture = fileURLToPath(new URL('./fixtures/fraymus-ultimate-0cd5dbf', import.meta.url));
const catalogDir = fileURLToPath(new URL('../../../catalog/apps', import.meta.url));
const commit = readFileSync(join(fixture, 'COMMIT'), 'utf8').trim();
const origin = { repo: 'eyeoverthink/fraymus-ultimate', commit, path: SEEDER_PATH };

// A live checkout can be checked too: FRAYMUS_ULTIMATE_DIR=/path/to/fraymus-ultimate npm test
const sources: [string, string][] = [['fixture 0cd5dbf', fixture]];
if (process.env.FRAYMUS_ULTIMATE_DIR) sources.push(['FRAYMUS_ULTIMATE_DIR', process.env.FRAYMUS_ULTIMATE_DIR]);

const EXPECTED_IDS = [
  'nomad_kiwix_server', 'nomad_qdrant', 'nomad_ollama', 'nomad_cyberchef', 'nomad_flatnotes',
  'nomad_kolibri_2', 'nomad_stirling_pdf', 'nomad_filebrowser', 'nomad_calibreweb', 'nomad_it_tools',
  'nomad_excalidraw', 'nomad_meshtastic_web', 'nomad_meshcore_web', 'nomad_homebox',
  'nomad_vaultwarden', 'nomad_jellyfin', 'nomad_translate', 'nomad_agent_factory',
];

test('reads all 18 built-in apps from the seeder without running it', () => {
  const rows = extractSeedRows(fixture);
  assert.deepEqual(rows.map((r) => r.service_name), EXPECTED_IDS);
});

for (const [label, dir] of sources) {
  test(`${label}: every app converts to a manifest that passes the schema`, () => {
    for (const row of extractSeedRows(dir)) {
      const r = validate('app', rowToManifest(row, origin));
      assert.ok(r.ok, `${row.service_name}: ${r.errors.join('; ')}`);
    }
  });

  test(`${label}: every app converts back with zero differences`, () => {
    const diffs = extractSeedRows(dir).flatMap((row) => diffRows(row, manifestToRow(rowToManifest(row, origin))));
    assert.deepEqual(diffs, []);
  });
}

test('with a real storage path, binds come back exactly as the seeder would write them', () => {
  const storage = '/opt/project-nomad/storage';
  for (const row of extractSeedRows(fixture)) {
    const expected = { ...row, container_config: row.container_config && row.container_config.split(STORAGE_TOKEN).join(storage) };
    const back = manifestToRow(rowToManifest(row), { storage });
    assert.deepEqual(diffRows(expected, back), []);
    assert.ok(!back.container_config?.includes(STORAGE_TOKEN));
  }
});

test('the committed catalog matches a fresh import, file for file', () => {
  const files = readdirSync(catalogDir).filter((f) => f.endsWith('.json')).sort();
  assert.deepEqual(files, EXPECTED_IDS.map((id) => `${id}.json`).sort());
  for (const row of extractSeedRows(fixture)) {
    const fresh = JSON.stringify(withAdditions(rowToManifest(row, origin)), null, 2) + '\n';
    assert.equal(readFileSync(join(catalogDir, `${row.service_name}.json`), 'utf8'), fresh, row.service_name);
  }
});

test('a change in a manifest shows up as a difference', () => {
  const row = extractSeedRows(fixture)[0];
  const m = rowToManifest(row);
  m.ports[0].host = 9999;
  const diffs = diffRows(row, manifestToRow(m));
  assert.equal(diffs.length, 1);
  assert.equal(diffs[0].field, 'container_config');
});

/** Builds a throwaway checkout whose seeder has one line swapped. */
function tamperedCheckout(from: string, to: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'fu-seed-'));
  cpSync(fixture, dir, { recursive: true });
  const file = join(dir, SEEDER_PATH);
  const text = readFileSync(file, 'utf8');
  assert.ok(text.includes(from), 'tamper target missing from fixture');
  writeFileSync(file, text.replace(from, to));
  return dir;
}

test('refuses to evaluate anything but literals and known constants', () => {
  const cases: [string, string, RegExp][] = [
    ["friendly_name: 'Information Library'", "friendly_name: require('child_process').execSync('id').toString()", /not supported/],
    ["display_order: 1,", 'display_order: Math.random(),', /not supported/],
    ["icon: 'IconBooks'", 'icon: SOMETHING_UNDEFINED', /unknown identifier/],
    ["installed: false,\n      installation_status: 'idle',", "installed: false,\n      ...extra,\n      installation_status: 'idle',", /plain "key: value"/],
  ];
  for (const [from, to, msg] of cases) {
    const dir = tamperedCheckout(from, to);
    try {
      assert.throws(() => extractSeedRows(dir), msg);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('refuses a row the manifest could not hold exactly', () => {
  const row = { ...extractSeedRows(fixture)[0] };
  assert.throws(() => rowToManifest({ ...row, ui_location: 'somewhere' }), /ui_location/);
  assert.throws(() => rowToManifest({ ...row, installed: true }), /uninstalled/);
  assert.throws(() => rowToManifest({ ...row, metadata: JSON.stringify({ gpu: true }) }), /metadata/);
  const cfg = JSON.parse(row.container_config!);
  cfg.HostConfig.PortBindings['8080/tcp'] = [{ HostIp: '127.0.0.1', HostPort: '8090' }];
  assert.throws(() => rowToManifest({ ...row, container_config: JSON.stringify(cfg) }), /binding/);
});

