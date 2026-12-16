// Step 11, first part: Scott OS's server face inside the core. The shared ScottHost suite from
// Scott-OS-v1 runs against the core's /api/scott routes, signed in as the owner, one fresh project
// per test (as Agent Factory runs it against its own route). Also: the vendored files are the ones
// VERSION.json names, and the routes keep the core's own guards.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore, type Core } from '../src/index.ts';
import { hashEmbedder } from '../../knowledge/test/helpers.ts';
import { runHostContract } from '../vendor/scott-os/scott-os-contract-suite.mjs';
import { httpHost } from '../vendor/scott-os/scott-os-server.mjs';

const PASSWORD = 'correct horse battery staple';
const dir = mkdtempSync(join(tmpdir(), 'fraymus-core-scott-'));
let core: Core;
let base = '';
let owner = { cookie: '', csrf: '' };

before(async () => {
  core = await createCore({ dataDir: join(dir, 'data'), port: 0, knowledge: { embed: hashEmbedder } });
  base = (await core.listen()).url;
  const res = await fetch(base + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: PASSWORD }) });
  owner = { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], csrf: (await res.json()).csrf };
});

after(async () => {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});

// The owner's browser: the session cookie and the CSRF token on every call.
const signedIn: typeof fetch = (input, init = {}) =>
  fetch(input, { ...init, headers: { ...(init.headers as Record<string, string>), cookie: owner.cookie, 'x-csrf-token': owner.csrf } });

runHostContract('the Fraymus core', async () => {
  const id = `p${randomUUID().slice(0, 8)}`;
  const host = httpHost(`${base}/api/scott/projects`, { projectId: id, fetch: signedIn });
  await host.getWorkspace();
  return {
    host,
    tamper(seq: number, field: string, value: unknown) {
      const file = join(dir, 'data', 'scott-os', id, 'ledger.jsonl');
      const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
      const i = lines.findIndex((l) => JSON.parse(l).seq === seq);
      lines[i] = JSON.stringify({ ...JSON.parse(lines[i]), [field]: value });
      writeFileSync(file, lines.join('\n') + '\n');
    },
  };
});

test('the vendored Scott OS files match VERSION.json', () => {
  const vdir = new URL('../vendor/scott-os/', import.meta.url);
  const version = JSON.parse(readFileSync(new URL('VERSION.json', vdir), 'utf8'));
  assert.equal(version.source, 'eyeoverthink/Scott-OS-v1, component/');
  for (const [name, sha] of Object.entries(version.files as Record<string, string>))
    assert.equal(createHash('sha256').update(readFileSync(new URL(name, vdir))).digest('hex'), sha, name);
  const shipped = readdirSync(vdir).filter((f) => !f.endsWith('.d.mts') && f !== 'README.md' && f !== 'VERSION.json').sort();
  assert.deepEqual(shipped, Object.keys(version.files).sort());
});

test('Scott OS routes keep the core\'s guards: owner session, CSRF, the change header', async () => {
  const url = `${base}/api/scott/projects/guards/scott`;
  assert.equal((await fetch(`${url}/workspace`)).status, 401);
  const agent = (await (await signedIn(`${base}/api/tokens`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'maestro' }) })).json()).token;
  assert.equal((await fetch(`${url}/workspace`, { headers: { authorization: `Bearer ${agent}` } })).status, 403);
  const ok = await signedIn(`${url}/workspace`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('x-frame-options'), 'DENY');
  assert.match(ok.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  const body = JSON.stringify({ text: 'Check the box' });
  // no CSRF token
  assert.equal((await fetch(`${url}/intent`, { method: 'POST', headers: { cookie: owner.cookie, 'content-type': 'application/json', 'x-scott-os': '1' }, body })).status, 403);
  // no change header
  assert.equal((await signedIn(`${url}/intent`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status, 403);
  const set = await signedIn(`${url}/intent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-scott-os': '1' }, body });
  assert.equal(set.status, 200);
  assert.equal((await signedIn(`${base}/api/scott/projects/..%2Fx/scott/workspace`)).status, 400);
  const api = (await (await signedIn(`${base}/api/openapi.json`)).json()) as { paths: Record<string, unknown> };
  assert.ok(api.paths['/api/scott/projects/{id}/scott/decide']);
});
