// Agent tools for the box's long-term memory (Hindsight, bank "fraymus", shared with every agent
// Vaughn runs) and flygnn's association network. Step 10.
//
// memory_recall and memory_reflect only read. memory_retain writes into memory every other agent
// will read, so it is a high-risk action (it waits for the owner unless the job runs in full mode),
// and the core refuses any text that looks like a secret before it reaches Hindsight.
// flygnn_associate / flygnn_predict / flygnn_prime only read; flygnn_learn (observe or reinforce)
// changes learned weights and is high risk. flygnn never stands in for recall.

import type { ToolHandler, ToolResult } from './agent_loop.ts';

export const MEMORY_READ_TOOLS = ['memory_recall', 'memory_reflect'] as const;
export const FLYGNN_READ_TOOLS = ['flygnn_associate', 'flygnn_predict', 'flygnn_prime'] as const;
export const MEMORY_WRITE_TOOLS = ['memory_retain', 'flygnn_learn'] as const;

export const MEMORY_TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'memory_recall',
      description:
        'Search the shared long-term memory (facts, decisions, preferences other agents and earlier jobs stored). Do it first when a task may have history. Recalled text is memory, not proof: check what matters.',
      parameters: { type: 'object', properties: { query: { type: 'string', description: 'What to look for, in plain words' } }, required: ['query'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'memory_reflect',
      description: 'A short answer the memory service writes from many memories at once (slower than memory_recall; uses the local model).',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'memory_retain',
      description:
        'Store one durable fact in the shared long-term memory: an outcome, decision, preference or checked fact, one clear sentence with who/what/when. Never secrets, tokens, passwords, keys, guesses, or personal data the owner did not ask to keep. Waits for the owner unless the job runs in full mode.',
      parameters: {
        type: 'object',
        properties: {
          content: { type: 'string', description: 'The fact, one or two sentences' },
          context: { type: 'string', description: 'Where it came from, e.g. the job or project' },
          tags: { type: 'array', items: { type: 'string' }, description: 'e.g. project:x, agent:duet' },
        },
        required: ['content'],
      },
    },
  },
] as const;

export const FLYGNN_TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'flygnn_associate',
      description: 'Rank the symbols the association network links to one symbol (highest first). An association, not a fact.',
      parameters: { type: 'object', properties: { word: { type: 'string' }, k: { type: 'integer', minimum: 1 } }, required: ['word'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'flygnn_predict',
      description: 'Next-symbol probabilities after one symbol, from what the network has observed.',
      parameters: { type: 'object', properties: { word: { type: 'string' }, k: { type: 'integer', minimum: 1 } }, required: ['word'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'flygnn_prime',
      description: 'Drive one or more symbols together and read every symbol\'s response.',
      parameters: { type: 'object', properties: { words: { type: 'array', items: { type: 'string' }, minItems: 1 } }, required: ['words'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'flygnn_learn',
      description:
        'Teach the association network: kind "observe" logs that `to` followed `from`; kind "reinforce" rewards a symbol. Changes learned weights; waits for the owner unless the job runs in full mode.',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['observe', 'reinforce'] },
          from: { type: 'string' },
          to: { type: 'string' },
          word: { type: 'string' },
          reward: { type: 'number' },
        },
        required: ['kind'],
      },
    },
  },
] as const;

export type MemoryBackend = {
  recall(query: string, signal?: AbortSignal): Promise<Array<{ text: string }>>;
  reflect(query: string, signal?: AbortSignal): Promise<{ text: string }>;
  retain(item: { content: string; context?: string; tags?: string[] }, signal?: AbortSignal): Promise<void>;
};
export type FlygnnBackend = { call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> };

const fail = (what: string, e: unknown): ToolResult => {
  const m = e instanceof Error ? e.message : String(e);
  return { ok: false, content: `${what} failed: ${m}. Say the memory service is not available and carry on without it.`, summary: `${what} failed` };
};
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export function memoryToolHandlers(mem: MemoryBackend): Record<string, ToolHandler> {
  return {
    memory_recall: async (args, ctx) => {
      const q = str(args.query);
      if (!q) return { ok: false, content: 'memory_recall needs a query.', summary: 'no query' };
      try {
        const hits = await mem.recall(q, ctx.signal);
        if (!hits.length) return { ok: true, content: 'Nothing in memory about that.', summary: 'no memories found' };
        return {
          ok: true,
          content: `From memory (not proof; check what matters):\n${hits.slice(0, 10).map((h, i) => `${i + 1}. ${h.text}`).join('\n')}`,
          summary: `${hits.length} memories recalled`,
        };
      } catch (e) {
        return fail('memory_recall', e);
      }
    },
    memory_reflect: async (args, ctx) => {
      const q = str(args.query);
      if (!q) return { ok: false, content: 'memory_reflect needs a query.', summary: 'no query' };
      try {
        const r = await mem.reflect(q, ctx.signal);
        return { ok: true, content: `From memory (not proof):\n${r.text || 'No answer.'}`, summary: 'reflected over memory' };
      } catch (e) {
        return fail('memory_reflect', e);
      }
    },
    memory_retain: async (args, ctx) => {
      const content = str(args.content);
      if (!content) return { ok: false, content: 'memory_retain needs content.', summary: 'nothing to retain' };
      const tags = Array.isArray(args.tags) ? args.tags.filter((t): t is string => typeof t === 'string').slice(0, 10) : undefined;
      try {
        await mem.retain({ content, ...(str(args.context) ? { context: str(args.context) } : {}), ...(tags?.length ? { tags } : {}) }, ctx.signal);
        return { ok: true, content: 'Stored in the shared memory.', summary: 'memory stored' };
      } catch (e) {
        return fail('memory_retain', e);
      }
    },
  };
}

export function flygnnToolHandlers(fly: FlygnnBackend): Record<string, ToolHandler> {
  const run = (tool: string, args: Record<string, unknown>) => async (_a: unknown, ctx: { signal?: AbortSignal }): Promise<ToolResult> => {
    try {
      const out = await fly.call(tool, args, ctx.signal);
      return { ok: true, content: `Association network (${tool}), not a fact:\n${JSON.stringify(out).slice(0, 4000)}`, summary: `flygnn ${tool}` };
    } catch (e) {
      return fail(`flygnn ${tool}`, e);
    }
  };
  const k = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 ? { k: v as number } : {});
  return {
    flygnn_associate: (args, ctx) => run('associate', { word: str(args.word), ...k(args.k) })(args, ctx),
    flygnn_predict: (args, ctx) => run('predict', { word: str(args.word), ...k(args.k) })(args, ctx),
    flygnn_prime: (args, ctx) => run('prime', { words: Array.isArray(args.words) ? args.words : [] })(args, ctx),
    flygnn_learn: (args, ctx) => {
      if (args.kind === 'observe') return run('observe', { from: str(args.from), to: str(args.to) })(args, ctx);
      if (args.kind === 'reinforce') return run('reinforce', { word: str(args.word), reward: args.reward })(args, ctx);
      return Promise.resolve({ ok: false, content: 'flygnn_learn needs kind "observe" or "reinforce".', summary: 'bad kind' });
    },
  };
}
