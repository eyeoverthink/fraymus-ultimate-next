// Document search: the chunker and keywords match the original's libraries, the rerank adds the
// original's boosts, and the knowledge base stores and finds chunks in both stores.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadCorpus } from '../src/eval/run.ts';
import {
  applySourceDiversity,
  chunkText,
  extractKeywords,
  KnowledgeBase,
  MemoryVectorStore,
  preprocessQuery,
  rerankResults,
  sanitizeText,
  SEARCH_DOCUMENT_PREFIX,
  SEARCH_QUERY_PREFIX,
  truncateToTokenLimit,
  type Embedder,
  type RagResult,
} from '../src/retrieval.ts';
import { ollamaEmbedder, QdrantVectorStore, SqliteVectorStore } from '../src/stores.ts';
import { hashEmbedder } from './helpers.ts';


test('the chunker cuts 3,000-character windows stepping by 2,700, as @chonkiejs 0.0.7 did', () => {
  const text = 'a'.repeat(2999) + 'b'.repeat(3000);
  const chunks = chunkText(text, 3000, 300);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].length, 3000);
  assert.equal(chunks[1], text.slice(2700, 5700));
  assert.equal(chunks[2], text.slice(5400));
  assert.deepEqual(chunkText('', 3000, 300), []);
  assert.throws(() => chunkText('x', 10, 10));
  // The character tokenizer keeps one code unit per code point, so an emoji loses its second half.
  assert.equal(chunkText('a😀b', 3000, 300)[0], 'a\uD83Db');
  // Checked once against the real library: the 34 corpus documents make 306 chunks.
  assert.equal(loadCorpus().reduce((n, d) => n + chunkText(d.text, 3000, 300).length, 0), 306);
});

test('text helpers: sanitize, truncate at a word, expand acronyms, extract keywords', () => {
  assert.equal(sanitizeText(' a\x00b\x07c\n\uD800 '), 'abc');
  const long = 'word '.repeat(1000);
  const cut = truncateToTokenLimit(long, 100);
  assert.ok(cut.length <= 200 && cut.endsWith('word'));
  assert.equal(truncateToTokenLimit('short', 100), 'short');
  assert.equal(preprocessQuery('What goes in an IFAK?'), 'What goes in an IFAK? individual first aid kit');
  assert.equal(preprocessQuery('constructor toString'), 'constructor toString', 'no prototype keys');
  assert.deepEqual(extractKeywords('How do I store the water for a long time?'), ['store', 'water', 'long', 'time']);
});

const r = (score: number, extra: Partial<RagResult> = {}): RagResult => ({
  text: '',
  score,
  keywords: '',
  chunk_index: 0,
  created_at: 0,
  ...extra,
});

test('rerank: no boost below 0.35, then keyword, direct-term and heading boosts, capped at 1', () => {
  const [low] = rerankResults([r(0.34, { text: 'boil water' })], ['boil', 'water'], 'boil water');
  assert.equal(low.finalScore, 0.34);

  // all keywords match (+0.1*s), both query terms over 3 letters match (+0.075*s), the heading holds both (+0.1*s)
  const [full] = rerankResults(
    [r(0.6, { text: 'Boil the water first', full_title: 'Water boiling' })],
    ['boil', 'water'],
    'boil water',
  );
  assert.ok(Math.abs(full.finalScore - 0.6 * (1 + 0.1 + 0.075 + 0.1)) < 1e-12);

  const [capped] = rerankResults([r(0.95, { text: 'boil water', full_title: 'boil water' })], ['boil', 'water'], 'boil water');
  assert.equal(capped.finalScore, 1);

  const order = rerankResults([r(0.5), r(0.7)], [], 'x');
  assert.deepEqual(order.map((o) => o.score), [0.7, 0.5]);
});

test('diversity: each further chunk from one document is worth 0.85 times less', () => {
  const out = applySourceDiversity([
    { ...r(0.9), source: 'a', finalScore: 0.9 },
    { ...r(0.89), source: 'a', finalScore: 0.89 },
    { ...r(0.8), source: 'b', finalScore: 0.8 },
  ]);
  assert.deepEqual(out.map((o) => o.source), ['a', 'b', 'a']);
  assert.ok(Math.abs(out[2].finalScore - 0.89 * 0.85) < 1e-12);
});

for (const kind of ['memory', 'sqlite'] as const) {
  test(`knowledge base (${kind}): add, search, collections, switched-off sources, delete`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kb-'));
    const store = kind === 'memory' ? new MemoryVectorStore() : new SqliteVectorStore(join(dir, 'k.db'));
    const seen: string[][] = [];
    const embed: Embedder = async (m, inputs) => {
      seen.push(inputs);
      return hashEmbedder(m, inputs);
    };
    const kb = new KnowledgeBase({ store, embed, now: () => 42 });
    assert.equal(await kb.hasDocuments(), false);
    assert.deepEqual(await kb.search('water'), []);

    await kb.addText('Boil water for one minute to purify it. At altitude boil for three minutes.', { source: 'water.md' });
    await kb.addText('Store canned food in a cool dry place and rotate it first in first out.', { source: 'food.md' });
    await kb.addText('Water bath canning suits high acid food.', { source: 'eval.md', collection: 'other' });
    assert.ok(seen[0][0].startsWith(SEARCH_DOCUMENT_PREFIX));

    const hits = await kb.search('how long to boil water', { scoreThreshold: 0.1 });
    assert.ok(seen.at(-1)![0].startsWith(SEARCH_QUERY_PREFIX));
    assert.equal(hits[0].metadata?.source, 'water.md');
    assert.ok(hits[0].score >= (hits[0].metadata?.semantic_score as number), 'boosted');
    assert.equal(await store.count('other'), 1);

    const scoped = await kb.search('canning water', { scoreThreshold: 0, collection: 'other' });
    assert.deepEqual(scoped.map((h) => h.metadata?.source), ['eval.md']);

    const floored = await kb.search('how long to boil water', { scoreThreshold: 0, minFinalScore: 0.99, floorOut: { candidates: 0, belowFloor: 0 } });
    assert.deepEqual(floored, []);

    if (store instanceof SqliteVectorStore) {
      assert.equal(store.setSourceActive('water.md', false), 1);
      const off = await kb.search('how long to boil water', { scoreThreshold: 0 });
      assert.ok(!off.some((h) => h.metadata?.source === 'water.md'), 'a switched-off source is not found');
      assert.deepEqual(store.sources().map((s) => [s.source, s.active]), [['eval.md', true], ['food.md', true], ['water.md', false]]);
    }
    assert.equal(await store.deleteCollection('other'), 1);
    assert.equal(await store.deleteSource('food.md'), 1);
    if (store instanceof SqliteVectorStore) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
}

test('a document is embedded in batches of 8 and a short answer from the embedder fails the add', async () => {
  const batches: number[] = [];
  const kb = new KnowledgeBase({
    store: new MemoryVectorStore(),
    embed: async (m, inputs) => {
      batches.push(inputs.length);
      return hashEmbedder(m, inputs);
    },
  });
  const { chunks } = await kb.addText('word '.repeat(4400));
  assert.equal(chunks, 9);
  assert.deepEqual(batches, [8, 1]);
  const bad = new KnowledgeBase({ store: new MemoryVectorStore(), embed: async () => [] });
  await assert.rejects(bad.addText('hello'), /0 vectors for 1 texts/);
});

test('ollamaEmbedder and QdrantVectorStore send the requests their servers expect', async () => {
  const sent: Array<{ url: string; method?: string; body?: any }> = [];
  const fake = async (url: string, init: { method?: string; body?: string } = {}) => {
    sent.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    if (url.endsWith('/api/embed')) return new Response(JSON.stringify({ embeddings: [[1, 0], [0, 1]] }));
    if (url.endsWith('/collections')) return new Response(JSON.stringify({ result: { collections: [] } }));
    if (url.includes('/points/search')) return new Response(JSON.stringify({ result: [{ score: 0.8, payload: { text: 't' } }] }));
    if (url.includes('/points/count')) return new Response(JSON.stringify({ result: { count: 3 } }));
    return new Response(JSON.stringify({ result: true }));
  };
  const embed = ollamaEmbedder('http://127.0.0.1:11434/', fake);
  assert.deepEqual(await embed('nomic-embed-text:v1.5', ['a', 'b']), [[1, 0], [0, 1]]);
  assert.deepEqual(sent[0], { url: 'http://127.0.0.1:11434/api/embed', method: 'POST', body: { model: 'nomic-embed-text:v1.5', input: ['a', 'b'] } });
  await assert.rejects(embed('m', ['only one']), /wrong number/);

  sent.length = 0;
  const q = new QdrantVectorStore({ url: 'http://qdrant:6333', fetch: fake });
  const hits = await q.search({ vector: [1, 0], limit: 15, scoreThreshold: 0.3, collection: '__nomad_eval__' });
  assert.deepEqual(hits, [{ score: 0.8, payload: { text: 't' } }]);
  assert.equal(sent[1].url, 'http://qdrant:6333/collections/nomad_knowledge_base');
  assert.deepEqual(sent[1].body, { vectors: { size: 768, distance: 'Cosine' } });
  const search = sent.find((s) => s.url.includes('/points/search'))!;
  assert.deepEqual(search.body.filter, {
    must_not: [{ key: 'active', match: { value: false } }],
    must: [{ key: 'collection', match: { value: '__nomad_eval__' } }],
  });
  assert.equal(await q.count(), 3);
  assert.equal(await q.deleteSource('x.md'), 3);
});
