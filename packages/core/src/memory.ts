// Long-term memory in the core (step 10).
//
// Hindsight (Vectorize AI, MIT) is kept as an installable app: it is fraymus-memory in the spine
// stack, unchanged. The core is now its client: owner routes to retain, recall and reflect on the
// shared bank, and the agent runtime's memory_recall / memory_reflect / memory_retain tools. When
// the spine stack is installed the core finds it by name (http://fraymus-memory:8888) and uses the
// HINDSIGHT_API_KEY the core itself made for it, so no key is ever typed or shown.
//
// flygnn's tool interface (eyeoverthink/flygnn, src/server.js) is an optional association
// service, not recall. Its reads are open to agents; its writes (observe, reinforce) change learned
// weights, so they are owner-only here and high risk in the runtime.
//
// Every retain and every flygnn write leaves a MEMORY receipt with a digest of what was stored,
// never the text. Reads leave none (as for knowledge searches): a receipt would have to carry the
// question. Text that looks like a secret, or holds one of the box's own secrets, is refused
// before it reaches Hindsight.

import { createHash } from 'node:crypto';
import type { AnchoredChain } from './anchor.ts';
import type { AppOps } from './apps.ts';
import { HttpError, type Route, type RouteContext } from './http.ts';
import { safeFetch, type IpClass } from '../../gateway/src/index.ts';
import { FlygnnClient, HindsightClient, MemoryError, isFlygnnTool, isFlygnnWrite, refuseToRetain, type FetchFn, type MemoryItem } from '../../memory/src/index.ts';

export interface MemoryOptions {
  /** Hindsight's REST address. Default: fraymus-memory in the spine stack, when installed. */
  hindsightUrl?: string;
  /** Hindsight's API key. Default: the HINDSIGHT_API_KEY the core made for the spine stack. */
  hindsightApiKey?: string;
  /** The shared bank (default "fraymus", as every other agent uses). */
  bank?: string;
  /** flygnn's HTTP tool interface. Default: the fraymus_flygnn app, when installed. */
  flygnnUrl?: string;
  /** For tests. */
  fetch?: FetchFn;
}

export interface MemoryState {
  hindsight(): HindsightClient | null;
  flygnn(): FlygnnClient | null;
  /** Checks the text, stores it, leaves the receipt. */
  retain(item: MemoryItem, who: string, signal?: AbortSignal): Promise<{ stored: number }>;
  /** Runs one flygnn tool; writes leave a receipt. */
  flygnnCall(tool: string, args: Record<string, unknown>, who: string, signal?: AbortSignal): Promise<unknown>;
}

const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

export function createMemory(opts: { apps: AppOps; chain: AnchoredChain; classify?: (ip: string) => IpClass; options?: MemoryOptions }): MemoryState {
  const o = opts.options ?? {};
  const fetchLan: FetchFn = o.fetch ?? (safeFetch({ network: 'lan', classify: opts.classify }) as FetchFn);
  const installed = (id: string) => !!opts.apps.installed(id);

  let hs: { key: string; client: HindsightClient } | null = null;
  const hindsight = (): HindsightClient | null => {
    const url = o.hindsightUrl ?? (installed('fraymus-memory') ? 'http://fraymus-memory:8888' : null);
    const key = o.hindsightApiKey ?? opts.apps.secretFor('fraymus-memory', 'HINDSIGHT_API_KEY');
    if (!url || !key) return null;
    const id = `${url}|${key}|${o.bank ?? ''}`;
    if (hs?.key !== id) hs = { key: id, client: new HindsightClient({ url, apiKey: key, bank: o.bank, fetch: fetchLan }) };
    return hs.client;
  };
  let fl: { url: string; client: FlygnnClient } | null = null;
  const flygnn = (): FlygnnClient | null => {
    const url = o.flygnnUrl ?? (installed('fraymus_flygnn') ? 'http://fraymus_flygnn:4183' : null);
    if (!url) return null;
    if (fl?.url !== url) fl = { url, client: new FlygnnClient({ url, fetch: fetchLan }) };
    return fl.client;
  };

  return {
    hindsight,
    flygnn,
    async retain(item, who, signal) {
      const h = hindsight();
      if (!h) throw new MemoryError('Hindsight is not set up: install the spine stack or set FRAYMUS_MEMORY_URL and its key', 503);
      const known = opts.apps.allSecretValues();
      if (o.hindsightApiKey) known.push(o.hindsightApiKey);
      for (const text of [item.content, item.context ?? '', ...(item.tags ?? [])]) {
        const why = refuseToRetain(text, known);
        if (why) throw new MemoryError(`Not stored: ${why}. Secrets never go into the shared memory.`, 422);
      }
      const out = await h.retain([item], { signal });
      await opts.chain.append({ type: 'MEMORY', what: `memory retained in bank ${h.bank} (sha256 ${digest(item).slice(0, 16)}, ${item.tags?.length ?? 0} tags)`, who });
      return { stored: out.stored };
    },
    async flygnnCall(tool, args, who, signal) {
      const f = flygnn();
      if (!f) throw new MemoryError('flygnn is not set up: install it or set FRAYMUS_FLYGNN_URL', 503);
      if (!isFlygnnTool(tool)) throw new MemoryError(`unknown flygnn tool "${tool}"`, 404);
      const out = await f.call(tool, args, signal);
      if (isFlygnnWrite(tool)) await opts.chain.append({ type: 'MEMORY', what: `flygnn ${tool} (args sha256 ${digest(args).slice(0, 16)})`, who });
      return out;
    },
  };
}

const TEXT = { type: 'string', minLength: 1, maxLength: 4000 };

export function buildMemoryRoutes(m: MemoryState): Route[] {
  const who = (ctx: RouteContext) => ctx.principal!.name;
  const asHttp = (e: unknown): never => {
    if (e instanceof MemoryError) throw new HttpError(e.status, e.message);
    throw e;
  };
  const need = () => m.hindsight() ?? asHttp(new MemoryError('Hindsight is not set up: install the spine stack or set FRAYMUS_MEMORY_URL and its key', 503));

  return [
    {
      method: 'GET', path: '/api/memory', access: 'owner', tag: 'memory',
      summary: 'Whether Hindsight and flygnn are set up and answering',
      responses: { '200': 'hindsight and flygnn status' },
      async handler() {
        const h = m.hindsight();
        const f = m.flygnn();
        let fly: unknown = { configured: false };
        if (f) {
          try {
            const t = await f.tools(AbortSignal.timeout(5000));
            fly = { configured: true, healthy: true, readOnly: t.readOnly, tools: t.tools.map((x) => x.name) };
          } catch (e) {
            fly = { configured: true, healthy: false, error: e instanceof Error ? e.message : String(e) };
          }
        }
        return { body: { hindsight: h ? { configured: true, healthy: await h.health(), bank: h.bank } : { configured: false }, flygnn: fly } };
      },
    },
    {
      method: 'POST', path: '/api/memory/retain', access: 'owner', tag: 'memory',
      summary: 'Store one fact in the shared bank. Text that looks like a secret is refused.',
      body: {
        type: 'object', additionalProperties: false, required: ['content'],
        properties: { content: TEXT, context: { type: 'string', maxLength: 500 }, tags: { type: 'array', maxItems: 10, items: { type: 'string', minLength: 1, maxLength: 64 } } },
      },
      responses: { '200': 'Stored', '422': 'Looks like a secret; not stored', '503': 'Hindsight is not set up', '502': 'Hindsight failed' },
      async handler(ctx) {
        const b = ctx.body as MemoryItem;
        return { body: await m.retain(b, who(ctx)).catch(asHttp) };
      },
    },
    {
      method: 'POST', path: '/api/memory/recall', access: 'agent', tag: 'memory',
      summary: 'Search the shared bank',
      body: {
        type: 'object', additionalProperties: false, required: ['query'],
        properties: { query: TEXT, types: { type: 'array', items: { enum: ['world', 'experience', 'observation'] } }, maxTokens: { type: 'integer', minimum: 64, maximum: 16384 }, budget: { enum: ['low', 'mid', 'high'] } },
      },
      responses: { '200': 'results', '503': 'Hindsight is not set up', '502': 'Hindsight failed' },
      async handler(ctx) {
        const b = ctx.body as { query: string; types?: string[]; maxTokens?: number; budget?: 'low' | 'mid' | 'high' };
        return { body: { results: await need().recall(b.query, b).catch(asHttp) } };
      },
    },
    {
      method: 'POST', path: '/api/memory/reflect', access: 'agent', tag: 'memory',
      summary: "An answer Hindsight writes from many memories (uses the spine's local model)",
      body: { type: 'object', additionalProperties: false, required: ['query'], properties: { query: TEXT, budget: { enum: ['low', 'mid', 'high'] } } },
      responses: { '200': 'text', '503': 'Hindsight is not set up', '502': 'Hindsight failed' },
      async handler(ctx) {
        const b = ctx.body as { query: string; budget?: 'low' | 'mid' | 'high' };
        return { body: await need().reflect(b.query, b).catch(asHttp) };
      },
    },
    {
      method: 'POST', path: '/api/flygnn/:tool', access: 'agent', tag: 'memory',
      summary: 'Run one flygnn tool (prime, associate, predict, export; observe and reinforce are owner-only)',
      body: { type: 'object' },
      maxBody: 64 * 1024,
      responses: { '200': 'result', '403': 'A write tool needs the owner, or flygnn is a read-only replica', '404': 'No such tool or word', '503': 'flygnn is not set up' },
      async handler(ctx) {
        const tool = ctx.params.tool;
        if (isFlygnnWrite(tool) && ctx.principal?.role !== 'owner') throw new HttpError(403, `${tool} changes learned weights; only the owner can call it here. Agents use flygnn_learn in a job.`);
        return { body: { result: await m.flygnnCall(tool, (ctx.body ?? {}) as Record<string, unknown>, who(ctx)).catch(asHttp) } };
      },
    },
  ];
}
