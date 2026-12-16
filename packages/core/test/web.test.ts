// Step 11: the core serves the web shell, pre-rendered pages with a strict CSP, and nothing outside
// its folder; the API is untouched. Also: a job's receipts for the Approvals page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createCore, type Core } from '../src/index.ts';
import { hashEmbedder } from '../../knowledge/test/helpers.ts';
import { PAGE_PATHS, WEB_CSP } from '../src/web.ts';

const dir = mkdtempSync(join(tmpdir(), 'fraymus-core-web-'));
const web = join(dir, 'dist');
let core: Core;
let base = '';

before(async () => {
  mkdirSync(join(web, 'assets'), { recursive: true });
  writeFileSync(join(web, 'index.html'), '<!doctype html><title>Home · Fraymus</title><h1>Home</h1>');
  for (const p of PAGE_PATHS.slice(1)) {
    mkdirSync(join(web, p.slice(1)), { recursive: true });
    writeFileSync(join(web, p.slice(1), 'index.html'), `<!doctype html><h1>${p}</h1>`);
  }
  writeFileSync(join(web, 'assets', 'index-abc.js'), 'console.log(1)');
  writeFileSync(join(dir, 'secret.txt'), 'not for the web');
  core = await createCore({ dataDir: join(dir, 'data'), port: 0, webDir: web, knowledge: { embed: hashEmbedder } });
  base = (await core.listen()).url;
});

after(async () => {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});

test('every page is served pre-rendered, with a CSP that allows only this origin', async () => {
  for (const p of PAGE_PATHS) {
    const res = await fetch(base + p);
    assert.equal(res.status, 200, p);
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(res.headers.get('content-security-policy'), WEB_CSP);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(await res.text(), p === '/' ? /<h1>Home<\/h1>/ : new RegExp(`<h1>${p}</h1>`));
  }
  assert.doesNotMatch(WEB_CSP, /https?:|\*/);
  const js = await fetch(base + '/assets/index-abc.js');
  assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.match(js.headers.get('cache-control') ?? '', /immutable/);
  assert.equal((await fetch(base + '/apps/')).status, 200);
});

test('nothing outside the folder, no other methods, and the API is still the API', async () => {
  const raw = (path: string) =>
    new Promise<number>((resolve) => {
      const u = new URL(base);
      request({ host: u.hostname, port: u.port, path, headers: { host: u.host } }, (r) => (r.resume(), resolve(r.statusCode ?? 0))).end();
    });
  assert.equal(await raw('/../secret.txt'), 404);
  assert.equal(await raw('/%2e%2e/secret.txt'), 404);
  assert.equal(await raw('/assets/../../secret.txt'), 404);
  assert.equal((await fetch(base + '/nope')).status, 404);
  assert.equal((await fetch(base + '/apps', { method: 'POST' })).status, 404);
  assert.equal((await fetch(base + '/api/health')).status, 200);
  assert.equal((await fetch(base + '/api/me')).status, 401);
  // The Host check still comes first
  assert.equal(await new Promise<number>((resolve) => {
    const u = new URL(base);
    request({ host: u.hostname, port: u.port, path: '/', headers: { host: 'evil.example:80' } }, (r) => (r.resume(), resolve(r.statusCode ?? 0))).end();
  }), 403);
});

test('a job\'s receipts: only that job\'s, from the verified chain', async () => {
  const res = await fetch(base + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: 'correct horse battery staple' }) });
  const h = { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], 'x-csrf-token': (await res.json()).csrf, 'content-type': 'application/json' };
  const pid = (await (await fetch(base + '/api/agent/projects', { method: 'POST', headers: h, body: JSON.stringify({ title: 'R', budget: 5 }) })).json()).id;
  const ids: string[] = [];
  for (const q of ['a', 'b']) ids.push((await (await fetch(`${base}/api/agent/projects/${pid}/jobs`, { method: 'POST', headers: h, body: JSON.stringify({ tool: 'run_shell', args: { command: q } }) })).json()).id);
  await new Promise((r) => setTimeout(r, 100));
  const r = await (await fetch(`${base}/api/agent/projects/${pid}/jobs/${ids[0]}/receipts`, { headers: h })).json();
  assert.equal(r.verified, true);
  assert.ok(r.receipts.length >= 2);
  assert.ok(r.receipts.every((x: { what: string }) => x.what.startsWith(`job ${ids[0]} `)));
  assert.deepEqual(r.receipts.slice(0, 2).map((x: { type: string }) => x.type), ['INTENT', 'HELD']);
  assert.equal((await fetch(`${base}/api/agent/projects/${pid}/jobs/nope/receipts`, { headers: h })).status, 404);
});
