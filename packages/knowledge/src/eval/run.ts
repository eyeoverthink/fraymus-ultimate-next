// eval:retrieval, ported: load the frozen corpus and the golden questions, ingest the corpus under
// the reserved eval collection, run every golden through the real search path and score it.
//
// The only model call is the embedding of each text, whose output is stable, so this tier is
// deterministic: a movement is a code change. The report has the same shape as the original's, so
// compareReports() can hold a run against the baselines it saved (eval/baselines/<fingerprint>).

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  CHAR_TO_TOKEN_RATIO,
  CHUNK_OVERLAP_TOKENS,
  EMBEDDING_DIMENSION,
  EMBEDDING_MODEL_NAME,
  KB_EVAL_COLLECTION,
  RAG_DEFAULT_SCORE_THRESHOLD,
  RAG_DEFAULT_TOP_K,
  TARGET_TOKENS_PER_CHUNK,
  type KnowledgeBase,
  type RetrievalStages,
} from '../retrieval.ts';
import { RAG_MIN_FINAL_SCORE } from '../relevance.ts';
import { docIdFromSource } from './corpus_source.ts';
import { assertGoldensMatchCorpus, computeCorpusFingerprint, parseGoldens, type Golden } from './golden_set.ts';
import { flattenByK, type EvalReport } from './report.ts';
import {
  aggregate,
  aggregateByTag,
  DEFAULT_K_VALUES,
  scoreCase,
  type RetrievalAggregate,
  type RetrievalCase,
  type RetrievalCaseResult,
  type ScoredChunk,
} from './retrieval_metrics.ts';

/** The eval fixtures that ship with this package. */
export const EVAL_DIR = join(import.meta.dirname, '..', '..', 'eval');

export type CorpusDocument = { docId: string; path: string; text: string };

export function loadCorpus(dir = join(EVAL_DIR, 'corpus')): CorpusDocument[] {
  const files = readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
  if (files.length === 0) throw new Error(`No corpus documents found in ${dir}`);
  return files.map((f) => ({ docId: basename(f, '.md'), path: join(dir, f), text: readFileSync(join(dir, f), 'utf8') }));
}

/** Golden suites by name (file name without .jsonl). Only "core" by default, as in the original. */
export function loadGoldens(suites: string[] = ['core'], dir = join(EVAL_DIR, 'goldens'), corpus = loadCorpus()): Golden[] {
  const available = readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort();
  const wanted = new Set(suites);
  const files = wanted.has('*') ? available : available.filter((f) => wanted.has(basename(f, '.jsonl')));
  if (files.length === 0) throw new Error(`No golden suites matched [${suites.join(', ')}]`);
  const out: Golden[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    for (const g of parseGoldens(readFileSync(join(dir, f), 'utf8'), f)) {
      if (seen.has(g.id)) throw new Error(`Duplicate golden id "${g.id}" in ${f}`);
      seen.add(g.id);
      out.push(g);
    }
  }
  assertGoldensMatchCorpus(out, corpus.map((d) => d.docId));
  return out;
}

/** The corpus plus the ingest settings that shaped it. Reports with different fingerprints don't compare. */
export function corpusFingerprint(corpus = loadCorpus(), embeddingModel = EMBEDDING_MODEL_NAME): string {
  return computeCorpusFingerprint(
    {
      documents: new Map(corpus.map((d) => [d.docId, d.text])),
      chunkTokens: TARGET_TOKENS_PER_CHUNK,
      chunkOverlapTokens: CHUNK_OVERLAP_TOKENS,
      charToTokenRatio: CHAR_TO_TOKEN_RATIO,
      embeddingModel,
      embeddingDimension: EMBEDDING_DIMENSION,
    },
    (s) => createHash('sha256').update(s).digest('hex'),
  );
}

/** Wipe the eval collection and ingest the corpus into it. Never touches other documents. */
export async function ingestCorpus(kb: KnowledgeBase, corpus = loadCorpus()): Promise<{ documents: number; chunks: number; removed: number }> {
  const removed = await kb.store.deleteCollection(KB_EVAL_COLLECTION);
  let chunks = 0;
  for (const doc of corpus) {
    chunks += (await kb.addText(doc.text, { source: doc.path, collection: KB_EVAL_COLLECTION })).chunks;
  }
  return { documents: corpus.length, chunks, removed };
}

export type RetrievalRunOptions = {
  topK?: number;
  scoreThreshold?: number;
  minFinalScore?: number;
  kValues?: number[];
  ablate?: boolean;
  corpusDir?: string;
};

export type RetrievalRunResult = {
  params: { topK: number; scoreThreshold: number; minFinalScore: number; kValues: number[] };
  overall: RetrievalAggregate;
  byTag: Record<string, RetrievalAggregate>;
  cases: RetrievalCaseResult[];
  ablation: { dense: RetrievalAggregate; reranked: RetrievalAggregate; diversified: RetrievalAggregate } | null;
  /** Chunks that didn't resolve to an eval document: non-zero means the collection filter leaked. */
  unresolvedChunks: number;
};

export async function runRetrieval(kb: KnowledgeBase, goldens: Golden[], opts: RetrievalRunOptions = {}): Promise<RetrievalRunResult> {
  const topK = opts.topK ?? RAG_DEFAULT_TOP_K;
  const scoreThreshold = opts.scoreThreshold ?? RAG_DEFAULT_SCORE_THRESHOLD;
  const minFinalScore = opts.minFinalScore ?? RAG_MIN_FINAL_SCORE;
  const kValues = opts.kValues ?? DEFAULT_K_VALUES;
  const corpusDir = opts.corpusDir ?? join(EVAL_DIR, 'corpus');
  const toCase = (g: Golden, retrieved: ScoredChunk[]): RetrievalCase => ({
    id: g.id,
    tags: g.tags,
    retrieved,
    relevantDocIds: g.relevantDocIds,
    expectRefusal: g.expectRefusal,
  });
  const stageChunks = (s: Array<{ source?: string; score: number }> | undefined): ScoredChunk[] =>
    (s ?? []).map((e) => ({ docId: docIdFromSource(e.source, corpusDir), score: e.score }));

  const cases: RetrievalCase[] = [];
  const dense: RetrievalCase[] = [];
  const reranked: RetrievalCase[] = [];
  const diversified: RetrievalCase[] = [];
  let unresolvedChunks = 0;

  for (const g of goldens) {
    const stages: RetrievalStages = {};
    const docs = await kb.search(g.query, {
      limit: topK,
      scoreThreshold,
      collection: KB_EVAL_COLLECTION,
      stagesOut: opts.ablate ? stages : undefined,
      minFinalScore,
    });
    cases.push(
      toCase(
        g,
        docs.map((d) => {
          const docId = docIdFromSource(d.metadata?.source, corpusDir);
          if (!docId) unresolvedChunks++;
          return { docId, score: d.score, semanticScore: d.metadata?.semantic_score };
        }),
      ),
    );
    if (opts.ablate) {
      dense.push(toCase(g, stageChunks(stages.dense)));
      reranked.push(toCase(g, stageChunks(stages.reranked)));
      diversified.push(toCase(g, stageChunks(stages.diversified)));
    }
  }

  const results = cases.map((c) => scoreCase(c, kValues));
  const agg = (cs: RetrievalCase[]) => aggregate(cs, cs.map((c) => scoreCase(c, kValues)), kValues);
  return {
    params: { topK, scoreThreshold, minFinalScore, kValues },
    overall: aggregate(cases, results, kValues),
    byTag: aggregateByTag(cases, results, kValues),
    cases: results,
    ablation: opts.ablate ? { dense: agg(dense), reranked: agg(reranked), diversified: agg(diversified) } : null,
    unresolvedChunks,
  };
}

/** The flat metric names a report carries (recall@1 … nonEmptyRateOnRefusal). */
export function flattenRetrieval(agg: RetrievalAggregate): Record<string, number | null> {
  return {
    ...flattenByK('recall', agg.recall),
    ...flattenByK('hitRate', agg.hitRate),
    ...flattenByK('precision', agg.precision),
    ...flattenByK('ndcg', agg.ndcg),
    mrr: agg.mrr,
    emptyRateOnAnswerable: agg.emptyRateOnAnswerable,
    nonEmptyRateOnRefusal: agg.nonEmptyRateOnRefusal,
  };
}

export function retrievalReport(result: RetrievalRunResult, fingerprint: string, extra: { gitSha?: string | null; version?: string | null } = {}): EvalReport {
  return {
    meta: {
      kind: 'retrieval',
      createdAt: new Date().toISOString(),
      corpusFingerprint: fingerprint,
      gitSha: extra.gitSha ?? null,
      gitBranch: null,
      gitDirty: false,
      nomadVersion: extra.version ?? null,
      platform: { cpuArchitecture: process.arch, osName: process.platform, nodeVersion: process.version },
      params: { ...result.params, tag: null },
    },
    metrics: flattenRetrieval(result.overall),
    byTag: Object.fromEntries(Object.entries(result.byTag).map(([tag, a]) => [tag, flattenRetrieval(a)])),
    cases: result.cases,
  };
}

/** The saved baseline for a fingerprint, if there is one. */
export function loadBaseline(fingerprint: string, dir = join(EVAL_DIR, 'baselines')): EvalReport | null {
  try {
    return JSON.parse(readFileSync(join(dir, fingerprint, 'retrieval.json'), 'utf8')) as EvalReport;
  } catch {
    return null;
  }
}
