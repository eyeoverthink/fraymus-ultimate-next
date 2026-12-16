// Step 14's test in the core: importing a dump of a current install gives the same apps, settings
// and chat history. The dump is the real one in packages/migrate/test/fixtures (see the test there).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCore, type Core } from '../src/index.ts';
import { hashEmbedder } from '../../knowledge/test/helpers.ts';
import type { SignedPlan } from '../../contracts/src/types.ts';

const fixtures = fileURLToPath(new URL('../../migrate/test/fixtures/', import.meta.url));
const dump = readFileSync(join(fixtures, 'nomad-install.sql'), 'utf8');
const expected = JSON.parse(readFileSync(join(fixtures, 'nomad-install.expected.json'), 'utf8'));
const json = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v);
const PASSWORD = 'correct horse battery staple';
let dir: string;
let core: Core;
let base: string;
let owner: { cookie: string; csrf: string };
const plans: SignedPlan[] = [];

async function call(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { cookie: owner.cookie, 'x-csrf-token': owner.csrf };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fraymus-core-import-'));
  core = await createCore({
    dataDir: join(dir, 'data'),
    port: 0,
    knowledge: { embed: hashEmbedder },
    installer: {
      storageRoot: '/opt/fraymus/storage', network: 'fraymus_apps',
      async send(signed) {
        plans.push(signed);
        return { ok: true, status: 'done', planId: signed.plan.id, action: signed.plan.action, appId: signed.plan.appId, reasons: [], warnings: [], image: signed.plan.app?.image };
      },
    },
  });
  base = (await core.listen()).url;
  const res = await fetch(base + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: PASSWORD }) });
  owner = { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], csrf: (await res.json()).csrf };
});

after(async () => {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});

const oldInstalled: string[] = expected.services
  .filter((s: { installed: number; is_custom: number; is_link_tile: number }) => s.installed && !s.is_custom && !s.is_link_tile)
  .map((s: { service_name: string }) => s.service_name);

test('importing the dump brings over the settings, chat history and links as they were', async () => {
  const r = await call('POST', '/api/import/nomad', { dump });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.chats, 2);
  assert.equal(r.body.messages, 5);
  assert.deepEqual(r.body.profile, { gpu: { amdHsaOverride: '11.0.0' }, ollama: { flashAttention: false }, context: { cap: 16384 } });

  // Settings: every key and value of the old kv_store.
  const settings = (await call('GET', '/api/settings')).body.settings as { key: string; value: string | null }[];
  assert.deepEqual(
    settings.map((s) => ({ key: s.key, value: s.value })).sort((a, b) => a.key.localeCompare(b.key)),
    [...expected.kv_store].sort((a: { key: string }, b: { key: string }) => a.key.localeCompare(b.key)),
  );
  // The old remote Ollama is now the Ollama provider's address.
  assert.equal(core.state.db.prepare("SELECT value_json FROM provider_values WHERE provider_id = 'ollama' AND key = 'baseUrl'").get()!.value_json, '"http://192.168.1.50:11434"');

  // Chats: same titles, models, times, and every message with its role, text and sources.
  const list = (await call('GET', '/api/chats')).body.chats as { id: number; title: string }[];
  assert.equal(list.length, expected.chat_sessions.length);
  for (const e of expected.chat_sessions) {
    const id = list.find((c) => c.title === e.title)!.id;
    const chat = (await call('GET', `/api/chats/${id}`)).body;
    assert.equal(chat.model, e.model);
    assert.equal(chat.createdAt, e.created_at.replace(' ', 'T') + 'Z');
    assert.equal(chat.imported, true);
    const want = expected.chat_messages.filter((m: { session_id: number }) => m.session_id === e.id);
    assert.deepEqual(
      chat.messages.map((m: { role: string; content: string; sources: unknown; createdAt: string }) => [m.role, m.content, m.sources, m.createdAt]),
      want.map((m: { role: string; content: string; sources: unknown; created_at: string }) => [m.role, m.content, json(m.sources), m.created_at.replace(' ', 'T') + 'Z']),
    );
  }
  assert.deepEqual((await call('GET', '/api/links')).body.links, [{ id: 'nomad_link_nas', name: 'NAS', url: 'http://192.168.1.20:5000', description: 'The NAS in the closet', icon: 'IconServer', color: '#3b82f6' }]);

  // The receipt has counts and the dump's digest, never chat text or setting values.
  const log = readFileSync(core.state.chain.log.file, 'utf8');
  assert.match(log, /"type":"IMPORT"/);
  for (const secret of ['ceramic', 'O\\u0027Brien', '192.168.1.50', 'Maestro']) assert.ok(!log.includes(secret), secret);
});

test('the same dump twice is refused, so nothing is doubled', async () => {
  const again = await call('POST', '/api/import/nomad', { dump });
  assert.equal(again.status, 409);
  assert.equal((await call('GET', '/api/chats')).body.chats.length, 2);
  assert.equal((await call('POST', '/api/import/nomad', { dump: 'SELECT 1;' })).status, 422);
});

test('installing the imported apps gives the same apps the old box had; its own app is listed with the reason', async () => {
  const listed = (await call('GET', '/api/import')).body.apps as { id: string; kind: string; note: string | null }[];
  assert.deepEqual(listed.filter((a) => a.kind === 'catalog').map((a) => a.id), oldInstalled);
  assert.match(listed.find((a) => a.id === 'nomad_flatnotes')!.note!, /status was "error"/);

  const r = await call('POST', '/api/import/apps/install', {});
  assert.equal(r.status, 202, JSON.stringify(r.body));
  assert.deepEqual([...r.body.queued].sort(), [...oldInstalled].sort());
  await core.state.imports.batch;
  const installedNow = core.state.apps.listInstalled().map((a) => a.appId).sort();
  assert.deepEqual(installedNow, [...oldInstalled].sort());
  assert.deepEqual([...new Set(plans.map((p) => p.plan.appId))].sort(), [...oldInstalled].sort());
  assert.deepEqual(r.body.skipped.map((s: { id: string }) => s.id), ['nomad_custom_uptime_board']);
  assert.match(r.body.skipped[0].reason, /add it again as a verified app/);

  // Running it again installs nothing twice.
  const again = await call('POST', '/api/import/apps/install', {});
  assert.equal(again.body.jobs.length, 0);
});

test('chats saved on the new box sit beside the imported ones', async () => {
  const c = await call('POST', '/api/chats', { title: 'New on this box', model: 'fraymus-local' });
  assert.equal(c.status, 201);
  assert.equal((await call('POST', `/api/chats/${c.body.id}/messages`, { role: 'user', content: 'Hello' })).status, 201);
  const chat = (await call('GET', `/api/chats/${c.body.id}`)).body;
  assert.equal(chat.imported, false);
  assert.equal(chat.messages[0].content, 'Hello');
  assert.equal((await call('GET', '/api/chats')).body.chats[0].title, 'New on this box');
  assert.equal((await call('DELETE', `/api/chats/${c.body.id}`)).status, 200);
  assert.equal((await call('GET', `/api/chats/${c.body.id}`)).status, 404);
});
