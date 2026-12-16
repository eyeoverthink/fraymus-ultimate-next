import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore, assertBindAllowed, type Core } from '../src/index.ts';
import { verifyLog } from '../../receipts/src/index.ts';
import { validate } from '../../contracts/src/index.ts';

const PASSWORD = 'correct horse battery staple';
// GET /fraymus-ca.crt (step 16) is the box's CA certificate, public by nature; 404 while the network listener is off.
const PUBLIC = ['GET /api/health', 'GET /api/setup', 'POST /api/setup', 'POST /api/login', 'GET /fraymus-ca.crt'];

let dir: string;
let core: Core;
let base: string;
let clockNow = Date.parse('2026-12-16T02:00:00Z');

async function call(method: string, path: string, opts: { body?: unknown; cookie?: string; csrf?: string; bearer?: string; origin?: string; type?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = opts.type ?? 'application/json';
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.csrf) headers['x-csrf-token'] = opts.csrf;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  if (opts.origin) headers.origin = opts.origin;
  const res = await fetch(base + path, { method, headers, body: opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

const cookieOf = (h: Headers) => (h.get('set-cookie') ?? '').split(';')[0];

let owner: { cookie: string; csrf: string };

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fraymus-core-'));
  core = await createCore({ dataDir: dir, port: 0, clock: () => clockNow, loginMaxFailures: 3, loginLockMs: 60_000, sessionTtlMs: 60 * 60_000 });
  base = (await core.listen()).url;
});

after(async () => {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Turns /api/apps/:id into /api/apps/x so every route can be called. */
const concrete = (path: string) => path.replace(/:[A-Za-z_]+/g, '1');

test('before setup: every route except health, setup and sign-in refuses without a session', async () => {
  const seen: string[] = [];
  for (const r of core.routes) {
    const key = `${r.method} ${r.path}`;
    seen.push(key);
    if (PUBLIC.includes(key)) continue;
    const res = await call(r.method, concrete(r.path), { body: r.body ? {} : undefined });
    assert.equal(res.status, 401, `${key} answered ${res.status}`);
  }
  assert.deepEqual(core.routes.filter((r) => r.access === 'public').map((r) => `${r.method} ${r.path}`).sort(), [...PUBLIC].sort());
  assert.ok(seen.length >= 15);
});

test('setup makes the owner once, signs them in, and asks for a long password', async () => {
  assert.equal((await call('GET', '/api/setup')).body.needsSetup, true);
  assert.equal((await call('POST', '/api/setup', { body: { username: 'vaughn', password: 'short' } })).status, 400);
  const res = await call('POST', '/api/setup', { body: { username: 'vaughn', password: PASSWORD } });
  assert.equal(res.status, 201);
  const cookie = res.headers.get('set-cookie') ?? '';
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  owner = { cookie: cookieOf(res.headers), csrf: res.body.csrf };
  assert.equal((await call('GET', '/api/setup')).body.needsSetup, false);
  assert.equal((await call('POST', '/api/setup', { body: { username: 'someone', password: PASSWORD } })).status, 409);
  const stored = core.state.db.prepare('SELECT password_hash FROM users').get() as { password_hash: string };
  assert.match(stored.password_hash, /^scrypt\$/);
  assert.ok(!stored.password_hash.includes(PASSWORD));
});

test('after setup: still every non-public route refuses without a session, and with a bad token', async () => {
  for (const r of core.routes) {
    if (r.access === 'public') continue;
    assert.equal((await call(r.method, concrete(r.path), { body: r.body ? {} : undefined })).status, 401, `${r.method} ${r.path}`);
    assert.equal((await call(r.method, concrete(r.path), { bearer: 'fut_not-a-real-token' })).status, 401, `${r.method} ${r.path} (bad token)`);
    assert.equal((await call(r.method, concrete(r.path), { cookie: 'fu_session=forged' })).status, 401, `${r.method} ${r.path} (forged cookie)`);
  }
});

test('every route is in the API document, and the document names nothing else', async () => {
  const doc = (await call('GET', '/api/openapi.json', { cookie: owner.cookie })).body;
  assert.equal(doc.openapi, '3.1.0');
  const documented = Object.entries(doc.paths as Record<string, Record<string, { security: unknown[]; 'x-fraymus-access': string }>>).flatMap(([p, ops]) =>
    Object.entries(ops).map(([m, op]) => ({ key: `${m.toUpperCase()} ${p.replace(/\{([^}]+)\}/g, ':$1')}`, op })),
  );
  const routes = core.routes.map((r) => `${r.method} ${r.path}`).sort();
  assert.deepEqual(documented.map((d) => d.key).sort(), routes);
  for (const { key, op } of documented) {
    const route = core.routes.find((r) => `${r.method} ${r.path}` === key)!;
    assert.equal(op['x-fraymus-access'], route.access);
    assert.equal(op.security.length === 0, route.access === 'public', `${key} security`);
  }
});

test('changes with a session need the CSRF token and the same origin', async () => {
  const body = { name: 'maestro' };
  assert.equal((await call('POST', '/api/tokens', { cookie: owner.cookie, body })).status, 403);
  assert.equal((await call('POST', '/api/tokens', { cookie: owner.cookie, csrf: 'wrong', body })).status, 403);
  assert.equal((await call('POST', '/api/tokens', { cookie: owner.cookie, csrf: owner.csrf, origin: 'http://evil.example', body })).status, 403);
  assert.equal((await call('POST', '/api/tokens', { cookie: owner.cookie, csrf: owner.csrf, body: 'name=maestro', type: 'application/x-www-form-urlencoded' })).status, 415);
  const ok = await call('POST', '/api/tokens', { cookie: owner.cookie, csrf: owner.csrf, body });
  assert.equal(ok.status, 201);
  assert.match(ok.body.token, /^fut_/);
});

test('roles: a guest reads the catalog but nothing owner-only; an agent token reaches agent routes only', async () => {
  const add = await call('POST', '/api/users', { cookie: owner.cookie, csrf: owner.csrf, body: { username: 'guest1', password: PASSWORD } });
  assert.equal(add.status, 201);
  const login = await call('POST', '/api/login', { body: { username: 'guest1', password: PASSWORD } });
  assert.equal(login.status, 200);
  const guest = { cookie: cookieOf(login.headers), csrf: login.body.csrf };
  const apps = await call('GET', '/api/apps', { cookie: guest.cookie });
  assert.equal(apps.status, 200);
  assert.equal(apps.body.length, 18);
  for (const a of apps.body) assert.ok(validate('app', a).ok);
  assert.equal((await call('GET', '/api/apps/nomad_kiwix_server', { cookie: guest.cookie })).body.name, 'Information Library');
  assert.equal((await call('GET', '/api/apps/nope', { cookie: guest.cookie })).status, 404);
  for (const r of core.routes.filter((x) => x.access === 'owner' || x.access === 'agent')) {
    assert.equal((await call(r.method, concrete(r.path), { cookie: guest.cookie, csrf: guest.csrf, body: r.body ? {} : undefined })).status, 403, `guest on ${r.method} ${r.path}`);
  }
  const made = await call('POST', '/api/tokens', { cookie: owner.cookie, csrf: owner.csrf, body: { name: 'duet' } });
  const token = made.body.token as string;
  assert.equal((await call('GET', '/api/receipts/head', { bearer: token })).status, 200);
  assert.equal((await call('GET', '/api/apps', { bearer: token })).status, 200);
  for (const r of core.routes.filter((x) => x.access === 'owner')) {
    assert.equal((await call(r.method, concrete(r.path), { bearer: token, body: r.body ? {} : undefined })).status, 403, `agent on ${r.method} ${r.path}`);
  }
  assert.equal((await call('DELETE', `/api/tokens/${made.body.id}`, { cookie: owner.cookie, csrf: owner.csrf })).status, 200);
  assert.equal((await call('GET', '/api/receipts/head', { bearer: token })).status, 401);
  const stored = core.state.db.prepare('SELECT token_sha256 FROM api_tokens WHERE id = ?').get(made.body.id) as { token_sha256: string };
  assert.notEqual(stored.token_sha256, token);
});

test('sign-out ends the session; sessions expire', async () => {
  const login = await call('POST', '/api/login', { body: { username: 'vaughn', password: PASSWORD } });
  const s = { cookie: cookieOf(login.headers), csrf: login.body.csrf };
  assert.equal((await call('GET', '/api/me', { cookie: s.cookie })).status, 200);
  assert.equal((await call('POST', '/api/logout', { cookie: s.cookie, csrf: s.csrf })).status, 200);
  assert.equal((await call('GET', '/api/me', { cookie: s.cookie })).status, 401);
  const late = await call('POST', '/api/login', { body: { username: 'vaughn', password: PASSWORD } });
  const lateCookie = cookieOf(late.headers);
  clockNow += 61 * 60_000;
  assert.equal((await call('GET', '/api/me', { cookie: lateCookie })).status, 401);
  // the owner's first session is past its time too: sign in again for the remaining tests
  const again = await call('POST', '/api/login', { body: { username: 'vaughn', password: PASSWORD } });
  owner = { cookie: cookieOf(again.headers), csrf: again.body.csrf };
});

test('repeated wrong passwords lock that name for a while, and a wrong name looks the same as a wrong password', async () => {
  for (let i = 0; i < 3; i++) assert.equal((await call('POST', '/api/login', { body: { username: 'guest1', password: 'wrong password!!' } })).status, 401);
  assert.equal((await call('POST', '/api/login', { body: { username: 'guest1', password: PASSWORD } })).status, 429);
  clockNow += 61_000;
  assert.equal((await call('POST', '/api/login', { body: { username: 'guest1', password: PASSWORD } })).status, 200);
  const a = await call('POST', '/api/login', { body: { username: 'nobody-here', password: 'wrong password!!' } });
  const b = await call('POST', '/api/login', { body: { username: 'vaughn', password: 'wrong password!!' } });
  assert.deepEqual([a.status, a.body], [b.status, b.body]);
});

test('bad requests: unknown fields, oversized bodies, unknown routes', async () => {
  assert.equal((await call('POST', '/api/login', { body: { username: 'vaughn', password: PASSWORD, role: 'owner' } })).status, 400);
  assert.equal((await call('POST', '/api/login', { body: '{not json' })).status, 400);
  assert.equal((await call('POST', '/api/login', { body: { username: 'vaughn', password: 'x'.repeat(70_000) } })).status, 413);
  assert.equal((await call('GET', '/api/nothing-here')).status, 404);
  assert.equal((await call('DELETE', '/api/health')).status, 405);
  const h = await call('GET', '/api/health');
  assert.equal(h.headers.get('x-frame-options'), 'DENY');
  assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
});

test('sign-ins, users and tokens are on the signed receipt chain, and its head is kept in the database', async () => {
  const res = await call('GET', '/api/receipts', { cookie: owner.cookie });
  assert.equal(res.status, 200);
  assert.equal(res.body.verified, true);
  const whats = (res.body.receipts as { what: string; type: string }[]).map((r) => r.what);
  assert.ok(whats.includes('owner account vaughn made'));
  assert.ok(whats.includes('guest account guest1 added'));
  assert.ok(whats.some((w) => w.startsWith('agent token') && w.endsWith('revoked')));
  assert.ok(whats.includes('sign-in locked for guest1 after repeated failures'));
  assert.ok((res.body.receipts as { type: string }[]).every((r) => r.type === 'ACCESS'));
  const head = core.state.db.prepare('SELECT seq, hash FROM chain_head').get() as { seq: number; hash: string };
  const text = readFileSync(join(dir, 'receipts', 'chain.jsonl'), 'utf8');
  const v = await verifyLog(text, core.state.chain.signer.publicKey);
  assert.equal(v.ok, true);
  assert.deepEqual({ ...head }, { seq: v.records.at(-1)!.seq, hash: v.records.at(-1)!.hash });
  assert.equal(statSync(join(dir, 'keys', 'receipts.key.json')).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
});

test('restart keeps the chain; a log with records cut off the end, or edited, stops the core from starting', async () => {
  const copy = mkdtempSync(join(tmpdir(), 'fraymus-core-copy-'));
  try {
    // A second core over a copy of the data, so the running one is untouched.
    for (const f of ['core.db', 'receipts/chain.jsonl', 'keys/receipts.key.json']) {
      const src = join(dir, f);
      const dst = join(copy, f);
      (await import('node:fs')).mkdirSync(join(dst, '..'), { recursive: true });
      (await import('node:fs')).copyFileSync(src, dst);
    }
    core.state.db.exec('PRAGMA wal_checkpoint(FULL)');
    (await import('node:fs')).copyFileSync(join(dir, 'core.db'), join(copy, 'core.db'));
    const again = await createCore({ dataDir: copy, port: 0 });
    assert.equal(again.state.chain.head()?.hash, core.state.chain.head()?.hash);
    await again.close();

    const log = join(copy, 'receipts', 'chain.jsonl');
    const full = readFileSync(log, 'utf8');
    const lines = full.trimEnd().split('\n');
    writeFileSync(log, lines.slice(0, -2).join('\n') + '\n');
    await assert.rejects(createCore({ dataDir: copy, port: 0 }), /missing records/);
    writeFileSync(log, full.replace('guest account guest1 added', 'guest account guest2 added'));
    await assert.rejects(createCore({ dataDir: copy, port: 0 }), /does not verify/);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

test('listens on this machine only, unless remote access is switched on', async () => {
  assert.doesNotThrow(() => assertBindAllowed('127.0.0.1', false));
  assert.doesNotThrow(() => assertBindAllowed('::1', false));
  assert.doesNotThrow(() => assertBindAllowed('localhost', false));
  assert.throws(() => assertBindAllowed('0.0.0.0', false), /only listens on this machine/);
  assert.throws(() => assertBindAllowed('192.168.1.20', false), /only listens on this machine/);
  assert.doesNotThrow(() => assertBindAllowed('0.0.0.0', true));
  assert.equal(core.server.address() && (core.server.address() as { address: string }).address, '127.0.0.1');
});

test('the owner account can only be made from this machine', async () => {
  const { isLoopback } = await import('../src/routes.ts');
  assert.equal(isLoopback('127.0.0.1'), true);
  assert.equal(isLoopback('::ffff:127.0.0.1'), true);
  assert.equal(isLoopback('192.168.1.5'), false);
  assert.equal(isLoopback('::ffff:10.0.0.2'), false);
});
