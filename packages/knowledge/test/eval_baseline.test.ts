// eval:retrieval against the saved baselines.
//
// The live run needs the real embedding model (nomic-embed-text:v1.5 in Ollama), so it is a
// script: npm run eval:retrieval. What can be held here without a model is held here:
//   - the corpus and ingest settings give the same fingerprint as the newest saved baseline, so
//     a live run compares against it rather than being refused;
//   - the ported metrics, fed each baseline question's retrieved documents, give back the
//     baseline's own per-question numbers, and the ported aggregation gives back its totals;
//   - the whole harness runs end to end on a stand-in embedder, with no chunk leaking in from
//     outside the eval collection;
//   - the 1% comparison passes a baseline against itself and fails a moved metric.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { corpusFingerprint, ingestCorpus, loadBaseline, loadCorpus, loadGoldens, retrievalReport, runRetrieval } from '../src/eval/run.ts';
import { compareReports } from '../src/eval/report.ts';
import { aggregate, ndcgAtK, recallAtK, hitRateAtK, reciprocalRank, type RetrievalCaseResult } from '../src/eval/retrieval_metrics.ts';
import { KnowledgeBase, MemoryVectorStore } from '../src/retrieval.ts';
import { hashEmbedder } from './helpers.ts';

const FINGERPRINT = 'b4ebe5dce8699f5d';

test('the corpus and ingest settings match the newest saved baseline', () => {
  assert.equal(corpusFingerprint(), FINGERPRINT);
  assert.equal(loadCorpus().length, 34);
  assert.equal(loadGoldens().length, 99);
  assert.equal(loadGoldens(['*']).length, 128, 'core, long_context and off_topic');
  const base = loadBaseline(FINGERPRINT);
  assert.ok(base);
  assert.equal(base.meta.params.minFinalScore, 0.62);
  assert.equal(base.cases.length, 99);
});

test('the ported metrics give back every baseline number from its retrieved documents', () => {
  const base = loadBaseline(FINGERPRINT)!;
  const cases = base.cases as RetrievalCaseResult[];
  let checked = 0;
  for (const c of cases) {
    // Recall, hit rate, nDCG and MRR are document-level, so the deduplicated list is enough.
    const chunks = c.retrievedDocIds.map((docId) => ({ docId, score: 1 }));
    for (const k of [1, 3, 5, 10]) {
      assert.equal(recallAtK(chunks, c.relevantDocIds, k), c.recall[k], `${c.id} recall@${k}`);
      assert.equal(hitRateAtK(chunks, c.relevantDocIds, k), c.hitRate[k], `${c.id} hitRate@${k}`);
      const n = ndcgAtK(chunks, c.relevantDocIds, k);
      assert.ok(n === c.ndcg[k] || Math.abs((n ?? 0) - (c.ndcg[k] ?? 0)) < 1e-12, `${c.id} ndcg@${k}`);
    }
    assert.equal(reciprocalRank(chunks, c.relevantDocIds), c.reciprocalRank, `${c.id} mrr`);
    checked++;
  }
  assert.equal(checked, 99);

  const agg = aggregate(
    cases.map((c) => ({ id: c.id, tags: c.tags, retrieved: [], relevantDocIds: c.relevantDocIds, expectRefusal: c.expectRefusal })),
    cases,
  );
  const m = base.metrics;
  const near = (a: number | null, b: number | null) => (a === null ? b === null : Math.abs(a - (b as number)) < 1e-12);
  for (const k of [1, 3, 5, 10]) {
    assert.ok(near(agg.recall[k], m[`recall@${k}`]), `recall@${k}`);
    assert.ok(near(agg.hitRate[k], m[`hitRate@${k}`]), `hitRate@${k}`);
    assert.ok(near(agg.precision[k], m[`precision@${k}`]), `precision@${k}`);
    assert.ok(near(agg.ndcg[k], m[`ndcg@${k}`]), `ndcg@${k}`);
  }
  assert.ok(near(agg.mrr, m.mrr));
  assert.ok(near(agg.emptyRateOnAnswerable, m.emptyRateOnAnswerable));
  assert.ok(near(agg.nonEmptyRateOnRefusal, m.nonEmptyRateOnRefusal));
});

test('the harness runs end to end on a stand-in embedder, with nothing leaking in', async () => {
  const store = new MemoryVectorStore();
  const kb = new KnowledgeBase({ store, embed: hashEmbedder });
  await kb.addText('A user document about boiling water that must never reach an eval result.', { source: '/home/me/notes.md' });
  const ingest = await ingestCorpus(kb);
  assert.deepEqual(ingest, { documents: 34, chunks: 306, removed: 0 });
  assert.equal((await ingestCorpus(kb)).removed, 306, 'a re-ingest replaces the eval chunks');
  assert.equal(await store.count(), 307, 'the user document is untouched');

  // The stand-in's cosines sit far below nomic's, so the floors are off for it.
  const result = await runRetrieval(kb, loadGoldens(), { ablate: true, scoreThreshold: 0, minFinalScore: 0 });
  assert.equal(result.cases.length, 99);
  assert.equal(result.unresolvedChunks, 0);
  assert.ok(result.ablation);
  const report = retrievalReport(result, corpusFingerprint());
  assert.equal(report.meta.corpusFingerprint, FINGERPRINT);
  assert.deepEqual(Object.keys(report.metrics), Object.keys(loadBaseline(FINGERPRINT)!.metrics));
  // A bag-of-words stand-in still finds most answers, which shows the search path is wired.
  assert.ok((result.overall.hitRate[5] ?? 0) > 0.5, `hitRate@5 ${result.overall.hitRate[5]}`);
});

test('the 1% comparison passes the baseline against itself and fails a moved metric', () => {
  const base = loadBaseline(FINGERPRINT)!;
  const same = compareReports(base, base, 0.01);
  assert.equal(same.comparable, true);
  assert.equal(same.regressions.length, 0);
  const worse = structuredClone(base);
  worse.metrics['recall@1'] = (worse.metrics['recall@1'] as number) - 0.011;
  const r = compareReports(base, worse, 0.01);
  assert.deepEqual(r.regressions.map((d) => d.metric), ['recall@1']);
  const other = structuredClone(base);
  other.meta.corpusFingerprint = '0000000000000000';
  assert.equal(compareReports(base, other, 0.01).comparable, false, 'a different corpus is refused');
});
