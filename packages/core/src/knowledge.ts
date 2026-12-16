// The knowledge module's place in the core (step 8): the owner's documents, search over them,
// the offline library and the offline maps, and the RAG pipeline that turns a conversation into
// the messages a model is given.
//
// Everything is local. The embedder (Ollama) and the library (Kiwix) are reached with the
// gateway's safeFetch held to the local network; documents live in knowledge.db in the data
// folder (or in a Qdrant the owner points it at). Adding, removing or switching off a document
// leaves a KNOWLEDGE receipt; searches leave none, since they change nothing and a receipt would
// have to carry the question.

import { join } from 'node:path';
import type { AnchoredChain } from './anchor.ts';
import type { AppOps } from './apps.ts';
import { HttpError, type Route, type RouteContext } from './http.ts';
import { safeFetch, type Gateway, type IpClass } from '../../gateway/src/index.ts';
import {
  buildCitations,
  KnowledgeBase,
  LibrarySearch,
  ollamaEmbedder,
  PlaceLookup,
  QdrantVectorStore,
  RagPipeline,
  RelevanceJudge,
  SqliteVectorStore,
  type ChatFn,
  type Embedder,
  type VectorStore,
} from '../../knowledge/src/index.ts';

export interface KnowledgeOptions {
  /** Ollama for embeddings. Default: the installed Ollama app, else 127.0.0.1:11434. */
  ollamaUrl?: string;
  /** Use this Qdrant instead of knowledge.db in the data folder. */
  qdrantUrl?: string;
  /** The offline library. Default: the installed Kiwix app. */
  libraryUrl?: string;
  /** Folder of .pmtiles maps. Default: maps/ in the data folder. */
  mapsDir?: string;
  /** For tests. */
  embed?: Embedder;
  fetch?: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;
}

export interface KnowledgeState {
  kb: KnowledgeBase;
  store: VectorStore;
  library: LibrarySearch;
  places: PlaceLookup;
  pipeline: RagPipeline;
  close(): void;
}

export function createKnowledge(opts: {
  dataDir: string;
  apps: AppOps;
  gateway: Gateway;
  chain: AnchoredChain;
  classify?: (ip: string) => IpClass;
  options?: KnowledgeOptions;
}): KnowledgeState {
  const o = opts.options ?? {};
  const fetchLan = o.fetch ?? safeFetch({ network: 'lan', classify: opts.classify });
  const installed = (id: string) => !!opts.apps.installed(id);
  const ollamaUrl = () => o.ollamaUrl ?? (installed('nomad_ollama') ? 'http://nomad_ollama:11434' : 'http://127.0.0.1:11434');
  const embed: Embedder = o.embed ?? ((model, inputs) => ollamaEmbedder(ollamaUrl(), fetchLan)(model, inputs));
  const store: VectorStore = o.qdrantUrl
    ? new QdrantVectorStore({ url: o.qdrantUrl, fetch: fetchLan })
    : new SqliteVectorStore(join(opts.dataDir, 'knowledge.db'));
  const kb = new KnowledgeBase({ store, embed });
  const library = new LibrarySearch({
    fetch: fetchLan,
    baseUrl: () => o.libraryUrl ?? (installed('nomad_kiwix_server') ? 'http://nomad_kiwix_server:8080' : null),
  });
  const places = new PlaceLookup({ mapsDir: o.mapsDir ?? join(opts.dataDir, 'maps'), coords: (n) => library.coords(n) });

  // The rewrite and the relevance check go through the gateway like any other model call, and
  // leave the same kind of receipt (route, provider, model, time; never the text).
  const chat: ChatFn = async (req) => {
    const started = Date.now();
    const out = await opts.gateway.chat({
      model: req.model,
      messages: req.messages,
      max_tokens: req.numPredict,
      temperature: req.temperature,
      ...(req.format ? { response_format: { type: 'json_object' } } : {}),
    });
    await opts.chain.append({
      type: 'MODEL_RECEIPT',
      what: `knowledge pipeline call via ${out.route ?? 'direct'} → ${out.provider}/${out.model} ok in ${Date.now() - started} ms`,
      who: 'knowledge',
    });
    const choice = (out.body.choices as Array<{ message?: { content?: string } }> | undefined)?.[0];
    return { content: choice?.message?.content ?? '', structured: false };
  };
  const pipeline = new RagPipeline({ kb, chat, judge: new RelevanceJudge(chat), library, places });
  return {
    kb,
    store,
    library,
    places,
    pipeline,
    close() {
      if (store instanceof SqliteVectorStore) store.close();
    },
  };
}

const SOURCE = { type: 'string', minLength: 1, maxLength: 500 };

export function buildKnowledgeRoutes(k: KnowledgeState, chain: AnchoredChain): Route[] {
  const who = (ctx: RouteContext) => ctx.principal!.name;
  const sqlite = k.store instanceof SqliteVectorStore ? k.store : null;
  const fail = (e: unknown, what: string): never => {
    throw new HttpError(502, `${what}: ${e instanceof Error ? e.message : String(e)}`);
  };

  return [
    {
      method: 'GET', path: '/api/knowledge', access: 'owner', tag: 'knowledge',
      summary: 'The documents in the knowledge base, with their chunk counts and whether each is switched on',
      responses: { '200': 'store, embeddingModel, chunks and documents' },
      async handler() {
        return {
          body: {
            store: sqlite ? 'sqlite' : 'qdrant',
            embeddingModel: k.kb.model,
            chunks: await k.store.count(),
            documents: sqlite ? sqlite.sources() : null,
          },
        };
      },
    },
    {
      method: 'POST', path: '/api/knowledge/documents', access: 'owner', tag: 'knowledge', maxBody: 8 * 1024 * 1024,
      summary: 'Add a text document. It replaces any earlier document with the same source.',
      body: {
        type: 'object', additionalProperties: false, required: ['source', 'text'],
        properties: {
          source: SOURCE,
          text: { type: 'string', minLength: 1, maxLength: 4_000_000 },
          title: { type: 'string', maxLength: 300 },
          collection: { type: 'string', minLength: 1, maxLength: 100, not: { const: '__nomad_eval__' } },
        },
      },
      responses: { '200': 'How many chunks were stored', '502': 'The embedding model could not be reached' },
      async handler(ctx) {
        const { source, text, title, collection } = ctx.body as { source: string; text: string; title?: string; collection?: string };
        const replaced = await k.store.deleteSource(source);
        const { chunks } = await k.kb
          .addText(text, { source, ...(title ? { article_title: title } : {}), ...(collection ? { collection } : {}) })
          .catch((e) => fail(e, 'Could not embed the document'));
        await chain.append({ type: 'KNOWLEDGE', what: `document ${source} added (${chunks} chunks${replaced ? `, replacing ${replaced}` : ''})`, who: who(ctx) });
        return { body: { source, chunks, replaced } };
      },
    },
    {
      method: 'DELETE', path: '/api/knowledge/documents', access: 'owner', tag: 'knowledge',
      summary: 'Remove a document: ?source=…',
      responses: { '200': 'How many chunks were removed', '400': 'No source given', '404': 'No such document' },
      async handler(ctx) {
        const source = ctx.query.get('source');
        if (!source) throw new HttpError(400, 'Give ?source=');
        const removed = await k.store.deleteSource(source);
        if (!removed) throw new HttpError(404, 'No document with that source.');
        await chain.append({ type: 'KNOWLEDGE', what: `document ${source} removed (${removed} chunks)`, who: who(ctx) });
        return { body: { source, removed } };
      },
    },
    {
      method: 'PUT', path: '/api/knowledge/documents/active', access: 'owner', tag: 'knowledge',
      summary: 'Switch a document on or off for search without removing it',
      body: { type: 'object', additionalProperties: false, required: ['source', 'active'], properties: { source: SOURCE, active: { type: 'boolean' } } },
      responses: { '200': 'Switched', '404': 'No such document', '501': 'Only the built-in store can switch documents' },
      async handler(ctx) {
        const { source, active } = ctx.body as { source: string; active: boolean };
        if (!sqlite) throw new HttpError(501, 'Switching documents on and off needs the built-in store.');
        if (!sqlite.setSourceActive(source, active)) throw new HttpError(404, 'No document with that source.');
        await chain.append({ type: 'KNOWLEDGE', what: `document ${source} switched ${active ? 'on' : 'off'}`, who: who(ctx) });
        return { body: { source, active } };
      },
    },
    {
      method: 'POST', path: '/api/knowledge/search', access: 'agent', tag: 'knowledge',
      summary: 'Search the documents. Chunks below the relevance floor (0.62 unless given) are left out.',
      body: {
        type: 'object', additionalProperties: false, required: ['query'],
        properties: {
          query: { type: 'string', minLength: 1, maxLength: 4000 },
          topK: { type: 'integer', minimum: 1, maximum: 20 },
          collection: { type: 'string', maxLength: 100 },
          minFinalScore: { type: 'number', minimum: 0, maximum: 1 },
        },
      },
      responses: { '200': 'chunks and citations', '502': 'The embedding model could not be reached' },
      async handler(ctx) {
        const b = ctx.body as { query: string; topK?: number; collection?: string; minFinalScore?: number };
        const chunks = await k.kb
          .search(b.query, { limit: b.topK, collection: b.collection, minFinalScore: b.minFinalScore ?? 0.62 })
          .catch((e) => fail(e, 'Search failed'));
        return { body: { chunks, citations: buildCitations(chunks) } };
      },
    },
    {
      method: 'POST', path: '/api/knowledge/context', access: 'agent', tag: 'knowledge',
      summary: 'Build the prompt for a conversation: documents, places and the library, fitted to the model\'s window',
      maxBody: 1024 * 1024,
      body: {
        type: 'object', additionalProperties: false, required: ['messages', 'model'],
        properties: {
          model: { type: 'string', minLength: 1, maxLength: 300 },
          messages: {
            type: 'array', minItems: 1, maxItems: 1000,
            items: { type: 'object', required: ['role', 'content'], properties: { role: { enum: ['system', 'user', 'assistant'] }, content: { type: 'string' } } },
          },
          libraryFallback: { type: 'boolean' },
          placeLookup: { type: 'boolean' },
          skipRetrieval: { type: 'boolean' },
          searchTimeoutMs: { type: 'integer', minimum: 100, maximum: 120000 },
        },
      },
      responses: { '200': 'messages to send, the chunks used and their citations' },
      async handler(ctx) {
        const b = ctx.body as { model: string; messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>; libraryFallback?: boolean; placeLookup?: boolean; skipRetrieval?: boolean; searchTimeoutMs?: number };
        const trace = await k.pipeline.buildPrompt(b.messages, b.model, {
          libraryFallback: b.libraryFallback,
          placeLookup: b.placeLookup,
          skipRetrieval: b.skipRetrieval,
          searchTimeoutMs: b.searchTimeoutMs,
        });
        return {
          body: {
            messages: trace.messages,
            injected: trace.injected,
            citations: buildCitations(trace.injected),
            rewrittenQuery: trace.rewrittenQuery,
            fromLibrary: trace.fromLibrary ?? false,
            fromPlaces: trace.fromPlaces ?? false,
            searchTimedOut: trace.searchTimedOut ?? false,
            numCtx: trace.numCtx,
            numPredict: trace.numPredict,
          },
        };
      },
    },
    {
      method: 'GET', path: '/api/library/search', access: 'agent', tag: 'knowledge',
      summary: 'The offline library\'s best page for a question: ?q=…',
      responses: { '200': 'page (or null) and the search hits', '400': 'No question given' },
      async handler(ctx) {
        const q = ctx.query.get('q')?.trim();
        if (!q) throw new HttpError(400, 'Give ?q=');
        const hits = await k.library.search(q, 5).catch(() => []);
        return { body: { page: await k.library.ground(q), hits } };
      },
    },
    {
      method: 'GET', path: '/api/places', access: 'agent', tag: 'knowledge',
      summary: 'Answer a place question from the offline maps: ?q=Where is Leith?',
      responses: { '200': 'answer (or null)', '400': 'No question given' },
      async handler(ctx) {
        const q = ctx.query.get('q')?.trim();
        if (!q) throw new HttpError(400, 'Give ?q=');
        return { body: { answer: await k.places.ground(q) } };
      },
    },
  ];
}
