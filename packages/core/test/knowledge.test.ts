// Step 8 in the core: the owner's documents, search for agents, the RAG context builder, the
// offline library, and receipts that never hold a document's or a question's text.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore, type Core } from '../src/index.ts';
import { classifyIp } from '../../gateway/src/index.ts';
import { hashEmbedder } from '../../knowledge/test/helpers.ts';
import { verifyLog } from '../../receipts/src/index.ts';

const PASSWORD = 'correct horse battery staple';
let dir: string;
let core: Core;
let base: string;
let owner: { cookie: string; csrf: string };
let agent: string;
let kiwix: Server;
let kiwixUrl: string;

const PAGE = '<p>Water purification is the process of removing undesirable chemicals and biological contaminants from water.</p>';

async function call(method: string, path: string, opts: { body?: unknown; auth?: 'owner' | 'agent' | null } = {}) {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if ((opts.auth === undefined ? 'owner' : opts.auth) === 'owner') Object.assign(headers, { cookie: owner.cookie, 'x-csrf-token': owner.csrf });
  if (opts.auth === 'agent') headers.authorization = `Bearer ${agent}`;
  const res = await fetch(base + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  kiwix = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.pathname === '/catalog/v2/entries') {
      return res.end('<feed><entry><title>Wikipedia</title><language>eng</language><tags>_ftindex:yes</tags><link href="/content/wiki_en"/></entry></feed>');
    }
    if (u.pathname === '/search') return res.end('<rss><item><title>Water purification</title><link>/content/wiki_en/A/Water_purification</link></item></rss>');
    if (u.pathname === '/content/wiki_en/A/Water_purification') return res.end(PAGE);
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => kiwix.listen(0, '127.0.0.1', () => r()));
  kiwixUrl = `http://127.0.0.1:${(kiwix.address() as { port: number }).port}`;
  dir = mkdtempSync(join(tmpdir(), 'fraymus-core-knowledge-'));
  core = await createCore({ dataDir: dir, port: 0, knowledge: { embed: hashEmbedder, libraryUrl: kiwixUrl } });
  base = (await core.listen()).url;
  const res = await fetch(base + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: PASSWORD }) });
  owner = { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], csrf: (await res.json()).csrf };
  agent = (await call('POST', '/api/tokens', { body: { name: 'maestro' } })).body.token;
});

after(async () => {
  await core.close();
  await new Promise((r) => kiwix.close(r));
  rmSync(dir, { recursive: true, force: true });
});

const receipts = () =>
  readFileSync(core.state.chain.log.file, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));

test('the owner adds documents; an agent searches them but may not add any', async () => {
  const add = await call('POST', '/api/knowledge/documents', {
    body: { source: 'notes/water.md', title: 'Water', text: 'Boil water for one minute to purify it. At high altitude boil it for three minutes.' },
  });
  assert.equal(add.status, 200, JSON.stringify(add.body));
  assert.deepEqual(add.body, { source: 'notes/water.md', chunks: 1, replaced: 0 });
  await call('POST', '/api/knowledge/documents', { body: { source: 'notes/food.md', text: 'Rotate stored food first in first out and keep it cool and dry.' } });

  assert.equal((await call('POST', '/api/knowledge/documents', { auth: 'agent', body: { source: 'x', text: 'y' } })).status, 403);
  assert.equal((await call('POST', '/api/knowledge/documents', { body: { source: 'x', text: 'y', collection: '__nomad_eval__' } })).status, 400);

  const s = await call('POST', '/api/knowledge/search', { auth: 'agent', body: { query: 'how long should I boil water', minFinalScore: 0 } });
  assert.equal(s.status, 200);
  assert.equal(s.body.chunks[0].metadata.source, 'notes/water.md');
  assert.equal(s.body.citations[0].source, 'notes/water.md');

  const list = await call('GET', '/api/knowledge');
  assert.equal(list.body.store, 'sqlite');
  assert.equal(list.body.chunks, 2);
  assert.deepEqual(list.body.documents.map((d: { source: string }) => d.source), ['notes/food.md', 'notes/water.md']);
  assert.equal((await call('GET', '/api/knowledge', { auth: 'agent' })).status, 403);
});

test('a document is replaced by source, switched off, and removed, each with a receipt', async () => {
  const again = await call('POST', '/api/knowledge/documents', { body: { source: 'notes/water.md', text: 'Boil water for one minute; at altitude three minutes.' } });
  assert.equal(again.body.replaced, 1);
  assert.equal((await call('PUT', '/api/knowledge/documents/active', { body: { source: 'notes/water.md', active: false } })).status, 200);
  const s = await call('POST', '/api/knowledge/search', { auth: 'agent', body: { query: 'boil water', minFinalScore: 0 } });
  assert.ok(!s.body.chunks.some((c: { metadata: { source: string } }) => c.metadata.source === 'notes/water.md'));
  assert.equal((await call('DELETE', '/api/knowledge/documents?source=notes%2Fwater.md')).status, 200);
  assert.equal((await call('DELETE', '/api/knowledge/documents?source=notes%2Fwater.md')).status, 404);

  const k = receipts().filter((r) => r.type === 'KNOWLEDGE');
  assert.deepEqual(
    k.map((r) => r.what.replace(/ \(.*\)$/, '')),
    ['document notes/water.md added', 'document notes/food.md added', 'document notes/water.md added', 'document notes/water.md switched off', 'document notes/water.md removed'],
  );
  const all = JSON.stringify(receipts());
  assert.ok(!all.includes('Boil water') && !all.includes('how long should I boil'), 'no document or question text in receipts');
  const v = await verifyLog(readFileSync(core.state.chain.log.file, 'utf8'), core.state.chain.signer.publicKey);
  assert.equal(v.ok, true);
});

test('the context builder adds the documents, or the library page when nothing matches', async () => {
  const withDocs = await call('POST', '/api/knowledge/context', {
    auth: 'agent',
    body: { model: 'fraymus-local', messages: [{ role: 'user', content: 'How do I rotate stored food?' }] },
  });
  assert.equal(withDocs.status, 200, JSON.stringify(withDocs.body));
  // The stand-in embedder scores far below the 0.62 floor, so nothing is injected here...
  assert.equal(withDocs.body.injected.length, 0);
  assert.equal(withDocs.body.fromLibrary, false);

  // ...and with the library fallback on, the library's page is used and cited.
  const lib = await call('POST', '/api/knowledge/context', {
    auth: 'agent',
    body: { model: 'fraymus-local', messages: [{ role: 'user', content: 'How do I purify water?' }], libraryFallback: true },
  });
  assert.equal(lib.body.fromLibrary, true);
  assert.equal(lib.body.citations[0].source, '/content/wiki_en/A/Water_purification');
  assert.ok(lib.body.messages.some((m: { role: string; content: string }) => m.role === 'system' && m.content.includes('Water purification is the process')));

  const page = await call('GET', '/api/library/search?q=How%20do%20I%20purify%20water%3F', { auth: 'agent' });
  assert.equal(page.body.page.metadata.article_title, 'Water purification');
  assert.equal((await call('GET', '/api/places?q=Where%20is%20Leith%3F', { auth: 'agent' })).body.answer, null, 'no maps installed');
});

test('the embedder is held to the local network', async () => {
  let hits = 0;
  const outside = createServer((_req, res) => {
    hits++;
    res.end('{}');
  });
  await new Promise<void>((r) => outside.listen(0, '127.0.0.2', () => r()));
  const d = mkdtempSync(join(tmpdir(), 'fraymus-core-knowledge-net-'));
  const c = await createCore({
    dataDir: d,
    port: 0,
    gatewayClassify: (ip) => (ip === '127.0.0.2' ? 'public' : classifyIp(ip)),
    knowledge: { ollamaUrl: `http://127.0.0.2:${(outside.address() as { port: number }).port}` },
  });
  const url = (await c.listen()).url;
  const res = await fetch(url + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: PASSWORD }) });
  const o = { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], csrf: (await res.json()).csrf };
  const add = await fetch(url + '/api/knowledge/documents', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: o.cookie, 'x-csrf-token': o.csrf },
    body: JSON.stringify({ source: 'a.md', text: 'hello there' }),
  });
  assert.equal(add.status, 502);
  assert.match((await add.json()).error, /outside this provider's network/);
  assert.equal(hits, 0, 'nothing reached the outside address');
  await c.close();
  await new Promise((r) => outside.close(r));
  rmSync(d, { recursive: true, force: true });
});
