// The dump reader against a real dump: fixtures/nomad-install.sql was made by running the original's
// own migrations (admin/database/migrations at 0cd5dbf) and seeder on MariaDB 10.11, adding a used
// box's apps, settings and chats through its own models and ChatService (make-fixture.seeder.ts.txt),
// and dumping it with mariadb-dump. nomad-install.expected.json is what the database itself said
// (JSON_OBJECT queries), so the reader is checked against the database, not against itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DumpError, isoTime, parseDump, profileHints, readNomadInstall, rowsOf } from '../src/index.ts';

const fixture = (f: string) => fileURLToPath(new URL(`./fixtures/${f}`, import.meta.url));
const sql = readFileSync(fixture('nomad-install.sql'), 'utf8');
const expected = JSON.parse(readFileSync(fixture('nomad-install.expected.json'), 'utf8'));
const json = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v);
const catalogIds = readdirSync(fileURLToPath(new URL('../../../catalog/apps', import.meta.url))).map((f) => f.replace(/\.json$/, ''));

test('every table, column and row the database held comes back from the dump', () => {
  const t = parseDump(sql);
  const services = rowsOf(t, 'services');
  assert.equal(services.length, expected.services.length);
  expected.services.forEach((e: Record<string, unknown>, i: number) => {
    for (const [k, v] of Object.entries(e)) {
      const got = services[i][k];
      if (k === 'container_config' && v !== null) assert.deepEqual(JSON.parse(String(got)), v, `${e.service_name}.${k}`);
      else assert.equal(got, v, `${e.service_name}.${k}`);
    }
  });
  assert.deepEqual(rowsOf(t, 'kv_store').map((r) => ({ key: r.key, value: r.value })), expected.kv_store);
  assert.deepEqual(rowsOf(t, 'chat_sessions').map((r) => ({ id: r.id, title: r.title, model: r.model, created_at: r.created_at, updated_at: r.updated_at })), expected.chat_sessions);
  assert.deepEqual(
    rowsOf(t, 'chat_messages').map((r) => ({ id: r.id, session_id: r.session_id, role: r.role, content: r.content, sources: r.sources === null ? null : JSON.parse(String(r.sources)), created_at: r.created_at })),
    expected.chat_messages.map((m: Record<string, unknown>) => ({ ...m, sources: json(m.sources) })),
  );
  assert.equal(t.get('adonis_schema')!.rows.length, 51);
});

test('mysqldump 8\'s layout (all rows on one line) and --complete-insert read the same', () => {
  // mysqldump 8 writes "INSERT INTO `t` VALUES (..),(..);" on one line; mariadb-dump puts each row on its own.
  const oneLine = sql.replace(/VALUES\n/g, 'VALUES ').replace(/\),\n\(/g, '),(');
  assert.notEqual(oneLine, sql);
  const a = parseDump(sql);
  const b = parseDump(oneLine);
  for (const name of ['services', 'kv_store', 'chat_sessions', 'chat_messages']) assert.deepEqual(b.get(name), a.get(name), name);
  const cols = a.get('kv_store')!.columns.map((c) => `\`${c}\``).join(', ');
  const complete = sql.replace('INSERT INTO `kv_store` VALUES', `INSERT INTO \`kv_store\` (${cols}) VALUES`);
  assert.deepEqual(parseDump(complete).get('kv_store'), a.get('kv_store'));
});

test('escapes, NULL, numbers, hex and _binary; quoted semicolons and comment markers stay text', () => {
  const t = parseDump(`CREATE TABLE \`x\` (
  \`a\` text,
  \`b\` int,
  \`c\` blob
);
INSERT INTO \`x\` VALUES ('it\\'s; -- not a comment /* nor this */\\n\\ttab \\\\ back','42',NULL),('two''quotes',-7,0x68656C6C6F),(_binary 'bin',3.5,_binary 'raw');`);
  assert.deepEqual(rowsOf(t, 'x'), [
    { a: "it's; -- not a comment /* nor this */\n\ttab \\ back", b: '42', c: null },
    { a: "two'quotes", b: -7, c: 'hello' },
    { a: 'bin', b: 3.5, c: 'raw' },
  ]);
});

test('a dump cut short, or a row that does not fit its table, is refused with a reason', () => {
  assert.throws(() => parseDump(sql.slice(0, sql.indexOf("'Most ceramic") + 20)), DumpError);
  assert.throws(() => parseDump("CREATE TABLE `y` (\n  `a` int\n);\nINSERT INTO `y` VALUES (1,2);"), /2 values for 1 columns/);
  assert.throws(() => readNomadInstall('CREATE TABLE `t` (\n  `a` int\n);', { catalogIds }), /not a dump of a Fraymus Ultimate box/);
});

test('the old box: its installed apps, a custom app as a manifest, a link, settings and chats', () => {
  const box = readNomadInstall(sql, { catalogIds });
  const installed = expected.services.filter((s: { installed: number; is_custom: number; is_link_tile: number }) => s.installed && !s.is_custom && !s.is_link_tile).map((s: { service_name: string }) => s.service_name);
  assert.deepEqual(box.apps.filter((a) => a.kind === 'catalog').map((a) => a.id), installed);
  assert.equal(box.apps.find((a) => a.id === 'nomad_flatnotes')!.status, 'error');
  assert.equal(box.apps.find((a) => a.id === 'nomad_jellyfin')!.customUrl, 'https://jellyfin.home.lan');
  assert.equal(box.apps.find((a) => a.id === 'nomad_jellyfin')!.autoUpdate, true);
  const custom = box.apps.find((a) => a.kind === 'custom')!;
  assert.equal(custom.manifest!.image, 'louislam/uptime-kuma:1.23.16');
  assert.deepEqual(custom.manifest!.volumes, [{ source: '${storage}/uptime', target: '/app/data', mode: null }]);
  assert.deepEqual(custom.manifest!.ports, [{ container: 3001, protocol: 'tcp', host: 3001 }]);
  assert.deepEqual(box.apps.find((a) => a.kind === 'link')!.link, { url: 'http://192.168.1.20:5000', description: 'The NAS in the closet', icon: 'IconServer', color: '#3b82f6' });
  assert.deepEqual(box.settings, expected.kv_store);
  assert.deepEqual(box.chats.map((c) => [c.title, c.model, c.messages.length]), [['Water filter for the cabin', 'llama3.1:8b', 2], ['Trail to the ridge 🏔️', 'qwen3:14b', 3]]);
  assert.equal(box.chats[0].createdAt, isoTime(expected.chat_sessions[0].created_at));
  assert.deepEqual(box.chats[0].messages[1].sources, json(expected.chat_messages[1].sources));
  assert.deepEqual(profileHints(box.settings), { gpu: { amdHsaOverride: '11.0.0' }, ollama: { flashAttention: false }, context: { cap: 16384 } });
  assert.match(box.digest, /^[0-9a-f]{64}$/);
});
