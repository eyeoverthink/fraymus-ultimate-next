// Document search: chunking, embedding, storing and the hybrid rerank.
//
// A port of RagService.embedAndStoreText and RagService.searchSimilarDocuments from the original
// admin, with the same numbers, in the same order, so the saved eval baselines still apply:
//   - chunks of 3,000 characters with 300 overlap (1,500 and 150 "tokens" at 2 characters each),
//     cut the way @chonkiejs/core 0.0.7's character TokenChunker cuts them;
//   - nomic-embed-text:v1.5 with its search_document: and search_query: prefixes;
//   - a candidate net 3x the result count at cosine 0.3, then keyword, direct-term and heading
//     boosts, then the relevance floor, then the 0.85^n same-document penalty.
// What changed is the plumbing. The embedder and the vector store are small interfaces, so the
// same code runs against Qdrant, against the SQLite store in sqlite-store.ts, or against fakes in
// the tests, and nothing here reaches the network on its own.

import { randomUUID } from 'node:crypto';
import { applyRelevanceFloor } from './relevance.ts';
import { removeStopwords } from './stopwords.ts';
import type { RetrievedChunk } from './types.ts';

export const EMBEDDING_MODEL_NAME = 'nomic-embed-text:v1.5';
export const EMBEDDING_DIMENSION = 768;
export const MAX_SAFE_TOKENS = 1600;
export const TARGET_TOKENS_PER_CHUNK = 1500;
export const CHUNK_OVERLAP_TOKENS = 150;
export const CHAR_TO_TOKEN_RATIO = 2;
export const SEARCH_DOCUMENT_PREFIX = 'search_document: ';
export const SEARCH_QUERY_PREFIX = 'search_query: ';
export const EMBEDDING_BATCH_SIZE = 8;
export const RAG_DEFAULT_TOP_K = 5;
export const RAG_DEFAULT_SCORE_THRESHOLD = 0.3;
/** The collection tag the eval corpus is stored under; never touched by anything else. */
export const KB_EVAL_COLLECTION = '__nomad_eval__';

/** Turns texts into vectors. Must return one vector per input, in order. */
export type Embedder = (model: string, inputs: string[]) => Promise<number[][]>;

export type StoredPoint = { id: string; vector: number[]; payload: Record<string, any> };
export type VectorHit = { score: number; payload: Record<string, any> };
export type VectorQuery = {
  vector: number[];
  limit: number;
  scoreThreshold: number;
  /** Only points tagged with this collection. Points switched off (active: false) never match. */
  collection?: string;
};

/** Where chunks live. Cosine similarity, highest first. */
export interface VectorStore {
  upsert(points: StoredPoint[]): Promise<void>;
  search(query: VectorQuery): Promise<VectorHit[]>;
  /** Points in a collection, or in total when none is given. */
  count(collection?: string): Promise<number>;
  deleteCollection(collection: string): Promise<number>;
  deleteSource(source: string): Promise<number>;
}

/** One entry in a recorded retrieval stage. */
export type StageEntry = { source?: string; score: number; semanticScore?: number };
export type RetrievalStages = {
  dense?: StageEntry[];
  reranked?: StageEntry[];
  diversified?: StageEntry[];
  candidates?: StageEntry[];
};
export type RetrievalFloorStats = { candidates: number; belowFloor: number };

// ---------------------------------------------------------------------------------------------
// Text helpers

/** Removes null bytes, control characters other than \n \r \t, and lone surrogates; trims. */
export function sanitizeText(text: string): string {
  return text
    .replace(/\x00/g, '')
    .replace(/[\x01-\x08\x0B-\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/[\uD800-\uDFFF]/g, '')
    .trim();
}

export function estimateTokenCount(text: string): number {
  return Math.ceil(text.length / CHAR_TO_TOKEN_RATIO);
}

/** Cuts text to a token budget at a word boundary when one is in the last 20%. */
export function truncateToTokenLimit(text: string, maxTokens: number): string {
  if (estimateTokenCount(text) <= maxTokens) return text;
  const maxChars = Math.floor(maxTokens * CHAR_TO_TOKEN_RATIO);
  let truncated = text.substring(0, maxChars);
  const lastSpace = truncated.lastIndexOf(' ');
  if (lastSpace > maxChars * 0.8) truncated = truncated.substring(0, lastSpace);
  return truncated;
}

/**
 * Fixed-size chunks as @chonkiejs/core 0.0.7's TokenChunker makes them with its character
 * tokenizer: one token per code point (its char code, so a character outside the BMP keeps only
 * its first half, as the original did), windows of `size` stepping by `size - overlap`.
 */
export function chunkText(text: string, size: number, overlap: number): string[] {
  if (size <= 0) throw new Error('chunkSize must be greater than 0');
  if (overlap < 0 || overlap >= size) throw new Error('chunkOverlap must be at least 0 and less than chunkSize');
  if (!text) return [];
  const codes = Array.from(text).map((c) => c.charCodeAt(0));
  const out: string[] = [];
  const step = size - overlap;
  for (let i = 0; i < codes.length; i += step) {
    const slice = codes.slice(i, i + size);
    let s = '';
    for (let j = 0; j < slice.length; j += 8192) s += String.fromCharCode(...slice.slice(j, j + 8192));
    out.push(s);
  }
  return out;
}

/** Domain abbreviations the original expanded before searching (28 entries). */
export const QUERY_EXPANSION_DICTIONARY: Record<string, string> = {
  bob: 'bug out bag',
  bov: 'bug out vehicle',
  bol: 'bug out location',
  edc: 'every day carry',
  mre: 'meal ready to eat',
  shtf: 'shit hits the fan',
  teotwawki: 'the end of the world as we know it',
  opsec: 'operational security',
  ifak: 'individual first aid kit',
  ghb: 'get home bag',
  ghi: 'get home in',
  wrol: 'without rule of law',
  emp: 'electromagnetic pulse',
  ham: 'ham amateur radio',
  nbr: 'nuclear biological radiological',
  cbrn: 'chemical biological radiological nuclear',
  sar: 'search and rescue',
  comms: 'communications radio',
  fifo: 'first in first out',
  mylar: 'mylar bag food storage',
  paracord: 'paracord 550 cord',
  ferro: 'ferro rod fire starter',
  bivvy: 'bivvy bivy emergency shelter',
  bdu: 'battle dress uniform',
  gmrs: 'general mobile radio service',
  frs: 'family radio service',
  nbc: 'nuclear biological chemical',
};

export function preprocessQuery(query: string): string {
  let expanded = query.trim();
  const expansions: string[] = [];
  for (const word of expanded.toLowerCase().split(/\s+/)) {
    const cleaned = word.replace(/[^\w]/g, '');
    if (Object.hasOwn(QUERY_EXPANSION_DICTIONARY, cleaned)) expansions.push(QUERY_EXPANSION_DICTIONARY[cleaned]);
  }
  if (expansions.length > 0) expanded = `${expanded} ${expansions.join(' ')}`;
  return expanded;
}

export function extractKeywords(query: string): string[] {
  const keywords = removeStopwords(query.split(' '))
    .map((word) => word.replace(/[^\w]/g, '').toLowerCase())
    .filter((word) => word.length > 2);
  return [...new Set(keywords)];
}

// ---------------------------------------------------------------------------------------------
// Rerank and diversity

export type RagResult = {
  text: string;
  score: number;
  keywords: string;
  chunk_index: number;
  created_at: number;
  article_title?: string;
  section_title?: string;
  full_title?: string;
  hierarchy?: string;
  document_id?: string;
  content_type?: string;
  source?: string;
  archive_title?: string;
  archive_date?: string;
};
export type RerankedResult = RagResult & { finalScore: number };

/** Below this cosine a chunk gets no boost, so keyword matches can't promote a weak hit. */
export const MIN_SEMANTIC_THRESHOLD = 0.35;
export const DIVERSITY_PENALTY = 0.85;

export function rerankResults(results: RagResult[], queryKeywords: string[], originalQuery: string): RerankedResult[] {
  return results
    .map((result) => {
      let finalScore = result.score;
      if (result.score < MIN_SEMANTIC_THRESHOLD) return { ...result, finalScore };

      const docKeywords = result.keywords
        .toLowerCase()
        .split(' ')
        .filter((k) => k.length > 0);
      const lowerText = result.text.toLowerCase();
      const matchingKeywords = queryKeywords.filter(
        (kw) => docKeywords.includes(kw.toLowerCase()) || lowerText.includes(kw.toLowerCase()),
      );
      const keywordOverlap = matchingKeywords.length / Math.max(queryKeywords.length, 1);
      const keywordBoost = Math.sqrt(keywordOverlap) * 0.1 * result.score;

      const queryTerms = originalQuery
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length > 3);
      const directMatches = queryTerms.filter((term) => lowerText.includes(term)).length;
      if (queryTerms.length > 0) {
        const directMatchBoost = Math.sqrt(directMatches / queryTerms.length) * 0.075 * result.score;
        if (directMatches > 0) finalScore += directMatchBoost;
      }

      const headingText = [result.full_title, result.section_title, result.article_title]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (headingText) {
        const headingHits = queryKeywords.filter((kw) => headingText.includes(kw.toLowerCase())).length;
        if (headingHits > 0) {
          finalScore += Math.sqrt(headingHits / Math.max(queryKeywords.length, 1)) * 0.1 * result.score;
        }
      }

      finalScore = Math.min(1.0, finalScore + keywordBoost);
      return { ...result, finalScore };
    })
    .sort((a, b) => b.finalScore - a.finalScore);
}

/** Greedy 0.85^n penalty for each earlier pick from the same document. */
export function applySourceDiversity(results: RerankedResult[]): RerankedResult[] {
  const counts = new Map<string, number>();
  return results
    .map((result) => {
      const key = result.document_id || result.source || 'unknown';
      const count = counts.get(key) || 0;
      counts.set(key, count + 1);
      return { ...result, finalScore: result.finalScore * Math.pow(DIVERSITY_PENALTY, count) };
    })
    .sort((a, b) => b.finalScore - a.finalScore);
}

// ---------------------------------------------------------------------------------------------
// The knowledge base

export type KnowledgeBaseOptions = {
  store: VectorStore;
  embed: Embedder;
  model?: string;
  /** Whether a source is switched on; new chunks carry it. Defaults to on. */
  isActive?: (source: string) => Promise<boolean> | boolean;
  now?: () => number;
};

export type SearchOptions = {
  limit?: number;
  scoreThreshold?: number;
  collection?: string;
  stagesOut?: RetrievalStages;
  minFinalScore?: number;
  floorOut?: RetrievalFloorStats;
};

export class KnowledgeBase {
  readonly store: VectorStore;
  readonly model: string;
  private embed: Embedder;
  private isActive: (source: string) => Promise<boolean> | boolean;
  private now: () => number;

  constructor(opts: KnowledgeBaseOptions) {
    this.store = opts.store;
    this.embed = opts.embed;
    this.model = opts.model ?? EMBEDDING_MODEL_NAME;
    this.isActive = opts.isActive ?? (() => true);
    this.now = opts.now ?? Date.now;
  }

  async hasDocuments(): Promise<boolean> {
    return (await this.store.count()) > 0;
  }

  /** Loads the embedding model once, so the first real search isn't the slow one. */
  async warm(): Promise<void> {
    await this.embed(this.model, [SEARCH_QUERY_PREFIX + 'warm up']);
  }

  /** Chunks, embeds and stores one document. Returns how many chunks were stored. */
  async addText(text: string, metadata: Record<string, any> = {}): Promise<{ chunks: number }> {
    const chunks = chunkText(
      text,
      Math.floor(TARGET_TOKENS_PER_CHUNK * CHAR_TO_TOKEN_RATIO),
      Math.floor(CHUNK_OVERLAP_TOKENS * CHAR_TO_TOKEN_RATIO),
    );
    if (chunks.length === 0) throw new Error('No text chunks generated for embedding.');

    const prefixed = chunks.map((chunk) => {
      let body = chunk;
      if (estimateTokenCount(SEARCH_DOCUMENT_PREFIX + body) > MAX_SAFE_TOKENS) {
        body = truncateToTokenLimit(body, MAX_SAFE_TOKENS - estimateTokenCount(SEARCH_DOCUMENT_PREFIX));
      }
      return SEARCH_DOCUMENT_PREFIX + body;
    });

    const vectors: number[][] = [];
    for (let i = 0; i < prefixed.length; i += EMBEDDING_BATCH_SIZE) {
      const batch = prefixed.slice(i, i + EMBEDDING_BATCH_SIZE);
      const got = await this.embed(this.model, batch);
      if (got.length !== batch.length) throw new Error(`embedder returned ${got.length} vectors for ${batch.length} texts`);
      vectors.push(...got);
    }

    const timestamp = this.now();
    const source = typeof metadata.source === 'string' ? sanitizeText(metadata.source) : 'unknown';
    const active = await this.isActive(source);
    const structural = metadata.full_title
      ? extractKeywords(String(metadata.full_title))
      : metadata.article_title
        ? extractKeywords(String(metadata.article_title))
        : [];

    const points: StoredPoint[] = chunks.map((chunk, index) => {
      const clean = sanitizeText(chunk);
      const keywords = [...new Set([...structural, ...extractKeywords(clean)])];
      return {
        id: randomUUID(),
        vector: vectors[index],
        payload: {
          ...metadata,
          text: clean,
          chunk_index: index,
          total_chunks: chunks.length,
          keywords: keywords.join(' '),
          char_count: clean.length,
          created_at: timestamp,
          source,
          active,
        },
      };
    });
    await this.store.upsert(points);
    return { chunks: chunks.length };
  }

  /** The top chunks for a query, reranked, floored and spread across documents. */
  async search(query: string, opts: SearchOptions = {}): Promise<RetrievedChunk[]> {
    const limit = opts.limit ?? RAG_DEFAULT_TOP_K;
    const scoreThreshold = opts.scoreThreshold ?? RAG_DEFAULT_SCORE_THRESHOLD;
    const minFinalScore = opts.minFinalScore ?? 0;

    if ((await this.store.count()) === 0) return [];

    const processed = preprocessQuery(query);
    const keywords = extractKeywords(processed);
    const truncated = truncateToTokenLimit(processed, MAX_SAFE_TOKENS - estimateTokenCount(SEARCH_QUERY_PREFIX));
    const prefixedQuery = SEARCH_QUERY_PREFIX + truncated;
    if (estimateTokenCount(prefixedQuery) > MAX_SAFE_TOKENS) return [];

    const [vector] = await this.embed(this.model, [prefixedQuery]);
    const hits = await this.store.search({
      vector,
      limit: limit * 3,
      scoreThreshold,
      collection: opts.collection,
    });

    const withMeta: RagResult[] = hits.map((h) => ({
      text: (h.payload.text as string) || '',
      score: h.score,
      keywords: (h.payload.keywords as string) || '',
      chunk_index: (h.payload.chunk_index as number) || 0,
      created_at: (h.payload.created_at as number) || 0,
      article_title: h.payload.article_title,
      section_title: h.payload.section_title,
      full_title: h.payload.full_title,
      hierarchy: h.payload.hierarchy,
      document_id: h.payload.document_id,
      content_type: h.payload.content_type,
      source: h.payload.source,
      archive_title: h.payload.archive_title,
      archive_date: h.payload.archive_date,
    }));

    const reranked = rerankResults(withMeta, keywords, query);
    const { survivors, belowFloor } = applyRelevanceFloor(reranked, minFinalScore);
    if (opts.floorOut) {
      opts.floorOut.candidates = reranked.length;
      opts.floorOut.belowFloor = belowFloor;
    }
    const diverse = applySourceDiversity(survivors);

    if (opts.stagesOut) {
      opts.stagesOut.dense = withMeta.slice(0, limit).map((r) => ({ source: r.source, score: r.score }));
      opts.stagesOut.reranked = reranked.slice(0, limit).map((r) => ({ source: r.source, score: r.finalScore }));
      opts.stagesOut.diversified = diverse.slice(0, limit).map((r) => ({ source: r.source, score: r.finalScore }));
      opts.stagesOut.candidates = reranked.map((r) => ({ source: r.source, score: r.finalScore, semanticScore: r.score }));
    }

    return diverse.slice(0, limit).map((r) => ({
      text: r.text,
      score: r.finalScore,
      metadata: {
        chunk_index: r.chunk_index,
        created_at: r.created_at,
        semantic_score: r.score,
        source: r.source,
        article_title: r.article_title,
        section_title: r.section_title,
        full_title: r.full_title,
        hierarchy: r.hierarchy,
        document_id: r.document_id,
        content_type: r.content_type,
        archive_title: r.archive_title,
        archive_date: r.archive_date,
      },
    }));
  }
}

// ---------------------------------------------------------------------------------------------
// Stores

export function cosine(a: number[], b: ArrayLike<number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

/** Keeps every point in memory. For tests and for the eval run. */
export class MemoryVectorStore implements VectorStore {
  points: StoredPoint[] = [];

  async upsert(points: StoredPoint[]): Promise<void> {
    for (const p of points) {
      const i = this.points.findIndex((q) => q.id === p.id);
      if (i >= 0) this.points[i] = p;
      else this.points.push(p);
    }
  }

  async search(q: VectorQuery): Promise<VectorHit[]> {
    return this.points
      .filter((p) => p.payload.active !== false && (q.collection === undefined || p.payload.collection === q.collection))
      .map((p) => ({ score: cosine(q.vector, p.vector), payload: p.payload }))
      .filter((h) => h.score >= q.scoreThreshold)
      .sort((a, b) => b.score - a.score)
      .slice(0, q.limit);
  }

  async count(collection?: string): Promise<number> {
    return collection === undefined ? this.points.length : this.points.filter((p) => p.payload.collection === collection).length;
  }

  async deleteCollection(collection: string): Promise<number> {
    const before = this.points.length;
    this.points = this.points.filter((p) => p.payload.collection !== collection);
    return before - this.points.length;
  }

  async deleteSource(source: string): Promise<number> {
    const before = this.points.length;
    this.points = this.points.filter((p) => p.payload.source !== source);
    return before - this.points.length;
  }
}
