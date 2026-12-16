// The RAG pipeline: from a conversation to the exact messages a model is given.
//
// A port of RagPipelineService.buildPrompt and RelevanceJudgeService. The order is the original's:
//   1. system prompts (the caller's, or the default) and the owner's own instructions;
//   2. the retrieval query: the last user message, or a one-line rewrite of it when the
//      conversation has two or more user turns (one short model call, JSON-constrained);
//   3. document search with the relevance floor, and an optional search time limit that backs
//      off after two late searches in a row (the embedder's warm-up doesn't count against it);
//   4. the optional relevance check on a model, which fails open;
//   5. place questions from the offline maps, then the library when nothing else was found;
//   6. the prompt budget: chunks per model size, then planPrompt fits history and context into
//      the model's window.
// Every outside call is a dependency, so the tests count calls instead of booting anything.

import { planPrompt, type BudgetTrace, type RagPlacement } from './context_budget.ts';
import { RAG_CONTEXT_LIMITS, RAG_PLACEMENT, QUERY_REWRITE_MAX_TOKENS, RELEVANCE_CHECK_MAX_TOKENS, SYSTEM_PROMPTS } from './prompts.ts';
import { buildContextBlock, getContextLimitsForModel } from './rag_prompt.ts';
import { RAG_MIN_FINAL_SCORE } from './relevance.ts';
import { buildJudgeInput, ON_TOPIC_SCHEMA, pickOnTopic } from './relevance_judge.ts';
import { RAG_DEFAULT_SCORE_THRESHOLD, RAG_DEFAULT_TOP_K, type RetrievalFloorStats, type SearchOptions } from './retrieval.ts';
import { pickQueries, QUERIES_SCHEMA, resolveStructured } from './structured_output.ts';
import { estimateMessagesTokens } from './token_estimate.ts';
import type { ChatMessage, RetrievedChunk } from './types.ts';

export type ChatRequest = {
  model: string;
  messages: ChatMessage[];
  numPredict?: number;
  temperature?: number;
  format?: unknown;
};
/** One model call. `structured` is true when the backend really constrained the output to `format`. */
export type ChatFn = (req: ChatRequest) => Promise<{ content: string; structured?: boolean }>;

export type JudgeResult = { kept: RetrievedChunk[]; rejected: number; judged: boolean; ms: number };

/** Asks a model whether the chunks are about the question; drops them all on a no. Fails open. */
export class RelevanceJudge {
  private chat: ChatFn;
  private log: (msg: string) => void;

  constructor(chat: ChatFn, log: (msg: string) => void = () => {}) {
    this.chat = chat;
    this.log = log;
  }

  async judge(question: string, chunks: RetrievedChunk[], model: string): Promise<JudgeResult> {
    const started = Date.now();
    const unjudged = (): JudgeResult => ({ kept: chunks, rejected: 0, judged: false, ms: Date.now() - started });
    if (chunks.length === 0 || !question.trim()) return unjudged();
    try {
      const res = await this.chat({
        model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPTS.relevance_check },
          {
            role: 'user',
            content: buildJudgeInput(
              question,
              chunks.map((c) => ({ text: c.text, title: c.metadata?.full_title || c.metadata?.article_title || c.metadata?.archive_title })),
            ),
          },
        ],
        numPredict: RELEVANCE_CHECK_MAX_TOKENS,
        temperature: 0,
        format: ON_TOPIC_SCHEMA,
      });
      const verdict = resolveStructured(res.content.trim(), pickOnTopic, res.structured === true);
      if (!verdict.ok) {
        this.log(`[RAG] relevance check on ${model} gave no usable verdict (${verdict.reason}); keeping all chunks`);
        return unjudged();
      }
      const ms = Date.now() - started;
      return verdict.value ? { kept: chunks, rejected: 0, judged: true, ms } : { kept: [], rejected: chunks.length, judged: true, ms };
    } catch (error) {
      this.log(`[RAG] relevance check on ${model} failed, keeping all chunks: ${error instanceof Error ? error.message : error}`);
      return unjudged();
    }
  }
}

export type PipelineOptions = {
  topK?: number;
  scoreThreshold?: number;
  collection?: string;
  /** Use the raw last user message; no rewrite call. */
  skipQueryRewrite?: boolean;
  /** Inject these chunks instead of searching (the eval's oracle mode). */
  oracleContext?: RetrievedChunk[];
  /** Leave out the owner's own instructions (evals do). */
  skipOwnerPrompt?: boolean;
  /** Skip hasDocuments, the rewrite and the search entirely. */
  skipRetrieval?: boolean;
  /** Ground the answer in the library's best page when nothing else was found. */
  libraryFallback?: boolean;
  /** Answer place questions from the offline maps. */
  placeLookup?: boolean;
  /** Give up on document search after this long (ms) and treat it as empty. */
  searchTimeoutMs?: number;
  ragPlacement?: RagPlacement;
  /** Post-rerank relevance floor; unset uses the owner's setting. */
  minFinalScore?: number;
  /** Model for the relevance check, null to skip; unset uses the owner's setting. */
  relevanceCheckModel?: string | null;
  /** Extra system text describing this system, added after the default prompt. */
  selfDescription?: string;
};

export type PipelineTrace = {
  rewrittenQuery: string | null;
  didRewrite: boolean;
  retrieved: RetrievedChunk[];
  injected: RetrievedChunk[];
  messages: ChatMessage[];
  numCtx: number | undefined;
  numPredict: number | undefined;
  contextLimits: { maxResults: number; maxTokens: number };
  timings: { rewriteMs: number; retrievalMs: number; relevanceCheckMs: number; libraryMs?: number };
  searchTimedOut?: boolean;
  fromLibrary?: boolean;
  fromPlaces?: boolean;
  minFinalScore: number;
  chunksBelowFloor: number;
  relevanceCheckModel: string | null;
  chunksRejectedByCheck: number;
  budget?: BudgetTrace;
  uncalibratedPromptTokens?: number;
};

export type PipelineDeps = {
  kb: {
    hasDocuments(): Promise<boolean>;
    search(query: string, opts: SearchOptions): Promise<RetrievedChunk[]>;
    warm?(): Promise<void>;
  };
  /** For the query rewrite. Without it the pipeline never rewrites. */
  chat?: ChatFn;
  judge?: Pick<RelevanceJudge, 'judge'>;
  library?: { ground(question: string): Promise<RetrievedChunk | null> };
  places?: { ground(question: string): Promise<RetrievedChunk | null> };
  /** The owner's own standing instructions (NOMAD.md in the original), or null. */
  ownerPrompt?: () => Promise<string | null>;
  /** The model's context window in tokens. Defaults to 8,192. */
  windowFor?: (model: string) => Promise<number>;
  /** Characters-per-token calibration for the model. Defaults to 1. */
  ratioFor?: (model: string) => Promise<number>;
  /** The model's parameter size as Ollama reports it ("8.0B"), when known. */
  parameterSize?: (model: string) => Promise<string | undefined>;
  /** The owner's relevance floor setting. Defaults to 0.62. */
  minFinalScore?: () => Promise<number>;
  /** The relevance-check model from the owner's settings, or null when the check is off. */
  checkModel?: (chatModel: string) => Promise<string | null>;
  /** A smaller model for the rewrite, when the owner set one. */
  tasksModel?: (chatModel: string) => Promise<string | null>;
  log?: (msg: string) => void;
};

export const LATE_SEARCHES_BEFORE_BACKOFF = 2;
export const SLOW_SEARCH_BACKOFF_MS = 10 * 60_000;
const WARM_LIMIT_MS = 30_000;

export class RagPipeline {
  private deps: PipelineDeps;
  private log: (msg: string) => void;
  /** Search was too slow recently: skip it until then. */
  searchSlowUntil = 0;
  lateStreak = 0;

  constructor(deps: PipelineDeps) {
    this.deps = deps;
    this.log = deps.log ?? (() => {});
  }

  async buildPrompt(messages: ChatMessage[], model: string, opts: PipelineOptions = {}): Promise<PipelineTrace> {
    const d = this.deps;
    const callerSystem = messages.filter((m) => m.role === 'system');
    const conversation = messages.filter((m) => m.role !== 'system');
    const systemBlocks: ChatMessage[] = [...callerSystem];
    if (callerSystem.length === 0) systemBlocks.push({ role: 'system', content: SYSTEM_PROMPTS.default });
    if (opts.selfDescription) systemBlocks.push({ role: 'system', content: opts.selfDescription });
    if (!opts.skipOwnerPrompt && d.ownerPrompt) {
      const own = await d.ownerPrompt();
      if (own) systemBlocks.unshift({ role: 'system', content: own });
    }

    const lastUserIndex = conversation.map((m) => m.role).lastIndexOf('user');
    const query: ChatMessage = lastUserIndex >= 0 ? conversation[lastUserIndex] : { role: 'user', content: '' };
    const history = lastUserIndex >= 0 ? conversation.slice(0, lastUserIndex) : conversation;

    const trace: PipelineTrace = {
      rewrittenQuery: null,
      didRewrite: false,
      retrieved: [],
      injected: [],
      messages: [...systemBlocks, ...conversation],
      numCtx: undefined,
      numPredict: undefined,
      contextLimits: { maxResults: RAG_DEFAULT_TOP_K, maxTokens: 0 },
      timings: { rewriteMs: 0, retrievalMs: 0, relevanceCheckMs: 0 },
      minFinalScore: 0,
      chunksBelowFloor: 0,
      relevanceCheckModel: null,
      chunksRejectedByCheck: 0,
    };

    let docs: RetrievedChunk[] = [];
    if (opts.oracleContext) {
      docs = opts.oracleContext;
      trace.retrieved = docs;
    } else if (!opts.skipRetrieval) {
      const rewriteStart = Date.now();
      const { query: retrievalQuery, didRewrite } = await this.retrievalQuery(conversation, model, opts);
      trace.timings.rewriteMs = Date.now() - rewriteStart;
      trace.rewrittenQuery = retrievalQuery;
      trace.didRewrite = didRewrite;

      if (retrievalQuery) {
        const retrievalStart = Date.now();
        const minFinalScore = opts.minFinalScore ?? (d.minFinalScore ? await d.minFinalScore() : RAG_MIN_FINAL_SCORE);
        const floor: RetrievalFloorStats = { candidates: 0, belowFloor: 0 };
        const search = () =>
          d.kb.search(retrievalQuery, {
            limit: opts.topK ?? RAG_DEFAULT_TOP_K,
            scoreThreshold: opts.scoreThreshold ?? RAG_DEFAULT_SCORE_THRESHOLD,
            collection: opts.collection,
            minFinalScore,
            floorOut: floor,
          });

        if (opts.searchTimeoutMs && Date.now() < this.searchSlowUntil) {
          docs = [];
        } else if (opts.searchTimeoutMs) {
          if (d.kb.warm) {
            let warmTimer: NodeJS.Timeout | undefined;
            await Promise.race([
              d.kb.warm().catch(() => {}),
              new Promise<void>((resolve) => {
                warmTimer = setTimeout(resolve, WARM_LIMIT_MS);
              }),
            ]);
            clearTimeout(warmTimer);
          }
          let timer: NodeJS.Timeout | undefined;
          const late = new Promise<'late'>((resolve) => {
            timer = setTimeout(() => resolve('late'), opts.searchTimeoutMs);
          });
          const got = await Promise.race([search().catch(() => [] as RetrievedChunk[]), late]);
          clearTimeout(timer);
          if (got === 'late') {
            this.lateStreak += 1;
            if (this.lateStreak >= LATE_SEARCHES_BEFORE_BACKOFF) {
              this.searchSlowUntil = Date.now() + SLOW_SEARCH_BACKOFF_MS;
              this.lateStreak = 0;
              this.log(`[RAG] document search was late ${LATE_SEARCHES_BEFORE_BACKOFF} times in a row; skipping it for 10 minutes`);
            }
            trace.searchTimedOut = true;
            docs = [];
          } else {
            this.lateStreak = 0;
            docs = got;
          }
        } else {
          docs = await search();
        }
        trace.timings.retrievalMs = Date.now() - retrievalStart;
        trace.retrieved = docs;
        trace.minFinalScore = minFinalScore;
        trace.chunksBelowFloor = floor.belowFloor;

        if (docs.length > 0) {
          const checkModel =
            opts.relevanceCheckModel !== undefined ? opts.relevanceCheckModel : d.checkModel ? await d.checkModel(model) : null;
          if (checkModel && d.judge) {
            const verdict = await d.judge.judge(retrievalQuery, docs, checkModel);
            docs = verdict.kept;
            trace.retrieved = docs;
            trace.relevanceCheckModel = checkModel;
            trace.chunksRejectedByCheck = verdict.rejected;
            trace.timings.relevanceCheckMs = verdict.ms;
          }
        }
      }
    }

    const lastQuestion = () => conversation.filter((m) => m.role === 'user').pop()?.content;
    if (opts.placeLookup && !opts.oracleContext && d.places) {
      const q = lastQuestion();
      if (typeof q === 'string' && q.trim()) {
        const place = await d.places.ground(q);
        if (place) {
          docs = [place, ...docs];
          trace.retrieved = docs;
          trace.fromPlaces = true;
        }
      }
    }
    if (opts.libraryFallback && !opts.oracleContext && docs.length === 0 && d.library) {
      const q = lastQuestion();
      if (typeof q === 'string' && q.trim()) {
        const libStart = Date.now();
        const page = await d.library.ground(q);
        trace.timings.libraryMs = Date.now() - libStart;
        if (page) {
          docs = [page];
          trace.retrieved = docs;
          trace.fromLibrary = true;
        }
      }
    }

    const parameterSize = d.parameterSize ? await d.parameterSize(model).catch(() => undefined) : undefined;
    const limits = getContextLimitsForModel(model, RAG_CONTEXT_LIMITS, parameterSize);
    trace.contextLimits = limits;
    const candidates = docs.slice(0, limits.maxResults);
    const contextWindow = d.windowFor ? await d.windowFor(model) : 8192;
    const ratio = d.ratioFor ? await d.ratioFor(model) : 1;

    const plan = planPrompt({
      systemBlocks,
      history,
      query,
      ragChunks: candidates,
      renderRagBlock: (chunks) => SYSTEM_PROMPTS.rag_context(buildContextBlock(chunks as RetrievedChunk[])),
      contextWindow,
      ratio,
      ragPlacement: opts.ragPlacement ?? RAG_PLACEMENT,
    });
    trace.messages = plan.messages as ChatMessage[];
    trace.injected = candidates.slice(0, plan.trace.chunksKept);
    trace.budget = plan.trace;
    trace.numCtx = contextWindow;
    trace.numPredict = plan.numPredict;
    trace.uncalibratedPromptTokens = estimateMessagesTokens(plan.messages, 1);
    return trace;
  }

  private async retrievalQuery(
    messages: ChatMessage[],
    model: string,
    opts: PipelineOptions,
  ): Promise<{ query: string | null; didRewrite: boolean }> {
    const d = this.deps;
    const last = [...messages].reverse().find((m) => m.role === 'user');
    const plain = { query: last?.content ?? null, didRewrite: false };
    try {
      if (!(await d.kb.hasDocuments())) return { query: null, didRewrite: false };
      if (opts.skipQueryRewrite || !d.chat) return plain;
      const recent = messages.slice(-6);
      if (recent.filter((m) => m.role === 'user').length < 2) return plain;

      const context = recent
        .map((m) => {
          const role = m.role === 'user' ? 'User' : 'Assistant';
          const content = m.role === 'assistant' ? m.content.slice(0, 200) + (m.content.length > 200 ? '...' : '') : m.content;
          return `${role}: "${content}"`;
        })
        .join('\n');
      const rewriteModel = (d.tasksModel ? await d.tasksModel(model) : null) ?? model;
      const res = await d.chat({
        model: rewriteModel,
        messages: [
          { role: 'system', content: SYSTEM_PROMPTS.query_rewrite },
          { role: 'user', content: `Conversation:\n${context}\n\nRewritten Query:` },
        ],
        numPredict: QUERY_REWRITE_MAX_TOKENS,
        temperature: 0,
        format: QUERIES_SCHEMA,
      });
      const raw = res.content.trim();
      const structured = resolveStructured(raw, pickQueries, res.structured === true);
      if (!structured.ok && structured.reason === 'constrained-parse-failed') return plain;
      const rewritten = structured.ok ? structured.value[0] : raw;
      if (!rewritten) return plain;
      return { query: rewritten, didRewrite: true };
    } catch (error) {
      this.log(`[RAG] query rewrite failed: ${error instanceof Error ? error.message : error}`);
      return plain;
    }
  }
}
