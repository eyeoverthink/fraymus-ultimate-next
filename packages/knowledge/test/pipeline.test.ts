// The pipeline's behaviour, ported from the original's two Japa suites (rag_retrieval_toggle.spec.ts
// and library_fallback.spec.ts) to node:test. They count calls, not just output: turning retrieval
// off means none of the expensive steps run at all.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RagPipeline, RelevanceJudge, type PipelineDeps } from '../src/pipeline.ts';
import { SYSTEM_PROMPTS } from '../src/prompts.ts';
import type { ChatMessage, RetrievedChunk } from '../src/types.ts';

function makeFakes(
  opts: {
    ownerPrompt?: string | null;
    searchResults?: RetrievedChunk[];
    checkModel?: string | null;
    onTopic?: boolean;
    searchDelayMs?: number;
    warmDelayMs?: number;
    libraryPage?: RetrievedChunk | null;
  } = {},
) {
  const calls = { hasDocuments: 0, search: 0, chat: 0, judge: 0, library: 0, warm: 0 };
  const judged = { question: '', model: '' };
  const args = { minFinalScore: undefined as number | undefined };
  const state = { searchDelayMs: opts.searchDelayMs ?? 0 };

  const kb: PipelineDeps['kb'] = {
    async hasDocuments() {
      calls.hasDocuments++;
      return true;
    },
    async search(_q, o) {
      calls.search++;
      args.minFinalScore = o.minFinalScore;
      if (state.searchDelayMs) await new Promise((r) => setTimeout(r, state.searchDelayMs));
      const results = opts.searchResults ?? [{ text: 'retrieved body', score: 0.9, metadata: { full_title: 'A Doc' } }];
      if (o.floorOut) {
        o.floorOut.candidates = 3;
        o.floorOut.belowFloor = 3 - results.length;
      }
      return results;
    },
  };
  if (opts.warmDelayMs !== undefined) {
    kb.warm = async () => {
      calls.warm++;
      await new Promise((r) => setTimeout(r, opts.warmDelayMs));
    };
  }

  const pipeline = new RagPipeline({
    kb,
    chat: async () => {
      calls.chat++;
      return { content: 'rewritten query' };
    },
    judge: {
      async judge(question, chunks, model) {
        calls.judge++;
        judged.question = question;
        judged.model = model;
        const on = opts.onTopic ?? true;
        return { kept: on ? chunks : [], rejected: on ? 0 : chunks.length, judged: true, ms: 7 };
      },
    },
    checkModel: async () => opts.checkModel ?? null,
    ownerPrompt: async () => opts.ownerPrompt ?? null,
    windowFor: async () => 8192,
    ratioFor: async () => 1,
    parameterSize: async () => '8.0B',
    library: {
      async ground() {
        calls.library++;
        return opts.libraryPage === undefined
          ? {
              text: 'Boil water for one minute to make it safe to drink.',
              score: 0.7,
              metadata: { article_title: 'Water purification', archive_title: 'Wikipedia', source: '/content/wikipedia/Water_purification', origin: 'library' },
            }
          : opts.libraryPage;
      },
    },
  });
  return { pipeline, calls, args, judged, state };
}

const userTurn: ChatMessage[] = [{ role: 'user', content: 'how do I purify water?' }];
const systems = (messages: ChatMessage[]) => messages.filter((m) => m.role === 'system').map((m) => m.content);
const hasContext = (messages: ChatMessage[]) => systems(messages).some((c) => c.includes('[Context 1'));

// --- skipRetrieval

test('skips every expensive step when retrieval is disabled', async () => {
  const { pipeline, calls } = makeFakes();
  const trace = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', { skipRetrieval: true });
  assert.equal(calls.hasDocuments, 0);
  assert.equal(calls.search, 0);
  assert.equal(calls.chat, 0);
  assert.deepEqual(trace.retrieved, []);
  assert.deepEqual(trace.injected, []);
  assert.equal(trace.rewrittenQuery, null);
  assert.equal(trace.didRewrite, false);
  assert.equal(hasContext(trace.messages), false);
});

test('still adds the default system prompt and the owner prompt when disabled', async () => {
  const { pipeline } = makeFakes({ ownerPrompt: 'Always answer in metric units.' });
  const trace = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', { skipRetrieval: true });
  assert.ok(systems(trace.messages).includes(SYSTEM_PROMPTS.default));
  assert.ok(systems(trace.messages).includes('Always answer in metric units.'));
});

test('retrieves as normal when the option is omitted', async () => {
  const { pipeline, calls } = makeFakes();
  const trace = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', {});
  assert.equal(calls.hasDocuments, 1);
  assert.equal(calls.search, 1);
  assert.equal(trace.retrieved.length, 1);
  assert.equal(trace.injected.length, 1);
  assert.equal(hasContext(trace.messages), true);
});

test('oracleContext still wins over skipRetrieval', async () => {
  const { pipeline, calls } = makeFakes();
  const oracle = [{ text: 'oracle body', score: 1, metadata: {} }];
  const trace = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', { skipRetrieval: true, oracleContext: oracle });
  assert.equal(calls.search, 0);
  assert.deepEqual(trace.retrieved, oracle);
  assert.equal(trace.injected.length, 1);
});

// --- relevance floor

test('adds no context block when nothing clears the floor', async () => {
  const { pipeline, calls } = makeFakes({ searchResults: [] });
  const trace = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', { minFinalScore: 0.62 });
  assert.equal(calls.search, 1);
  assert.deepEqual(trace.retrieved, []);
  assert.deepEqual(trace.injected, []);
  assert.equal(hasContext(trace.messages), false);
  assert.ok(systems(trace.messages).includes(SYSTEM_PROMPTS.default));
});

test('records the floor and the drop count on the trace', async () => {
  const { pipeline } = makeFakes({ searchResults: [] });
  const trace = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', { minFinalScore: 0.62 });
  assert.equal(trace.minFinalScore, 0.62);
  assert.equal(trace.chunksBelowFloor, 3);
});

test('an explicit floor overrides the owner setting', async () => {
  const { pipeline, args } = makeFakes();
  await pipeline.buildPrompt(userTurn, 'llama3.1:8b', { minFinalScore: 0.9 });
  assert.equal(args.minFinalScore, 0.9);
});

// --- relevance check

test('the relevance check does not run when the setting is off', async () => {
  const { pipeline, calls } = makeFakes();
  const trace = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', {});
  assert.equal(calls.judge, 0);
  assert.equal(trace.relevanceCheckModel, null);
  assert.equal(trace.injected.length, 1);
});

test('an off-topic verdict leaves nothing to add or cite', async () => {
  const { pipeline, calls } = makeFakes({ checkModel: 'llama3:8b', onTopic: false });
  const trace = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', {});
  assert.equal(calls.judge, 1);
  assert.deepEqual(trace.retrieved, []);
  assert.deepEqual(trace.injected, []);
  assert.equal(trace.chunksRejectedByCheck, 1);
  assert.equal(trace.relevanceCheckModel, 'llama3:8b');
  assert.equal(hasContext(trace.messages), false);
});

test('an on-topic verdict keeps what the floor kept', async () => {
  const { pipeline } = makeFakes({ checkModel: 'llama3:8b', onTopic: true });
  const trace = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', {});
  assert.equal(trace.injected.length, 1);
  assert.equal(trace.chunksRejectedByCheck, 0);
  assert.equal(trace.timings.relevanceCheckMs, 7);
});

test('the check judges the retrieval query, not the raw message', async () => {
  const { pipeline, judged } = makeFakes({ checkModel: 'llama3:8b' });
  await pipeline.buildPrompt(
    [
      { role: 'user', content: 'how do I purify water?' },
      { role: 'assistant', content: 'Boil it or use chlorine.' },
      { role: 'user', content: 'how long for the first one?' },
    ],
    'llama3.1:8b',
    {},
  );
  assert.equal(judged.question, 'rewritten query');
});

test('an explicit null skips the check whatever the setting says', async () => {
  const { pipeline, calls } = makeFakes({ checkModel: 'llama3:8b', onTopic: false });
  const trace = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', { relevanceCheckModel: null });
  assert.equal(calls.judge, 0);
  assert.equal(trace.injected.length, 1);
});

test('the check is skipped when the floor already left nothing', async () => {
  const { pipeline, calls } = makeFakes({ checkModel: 'llama3:8b', searchResults: [] });
  await pipeline.buildPrompt(userTurn, 'llama3.1:8b', { minFinalScore: 0.62 });
  assert.equal(calls.judge, 0);
});

test('RelevanceJudge fails open on a garbled or failed verdict and drops all on false', async () => {
  const chunks = [{ text: 'a', score: 0.9 }, { text: 'b', score: 0.8 }];
  const off = new RelevanceJudge(async () => ({ content: '{"on_topic": false}', structured: true }));
  assert.deepEqual((await off.judge('q', chunks, 'm')).kept, []);
  const on = new RelevanceJudge(async () => ({ content: '{"on_topic": true}', structured: true }));
  assert.equal((await on.judge('q', chunks, 'm')).kept.length, 2);
  const garbled = new RelevanceJudge(async () => ({ content: '{"on_to', structured: true }));
  const g = await garbled.judge('q', chunks, 'm');
  assert.equal(g.judged, false);
  assert.equal(g.kept.length, 2);
  const broken = new RelevanceJudge(async () => {
    throw new Error('down');
  });
  assert.equal((await broken.judge('q', chunks, 'm')).kept.length, 2);
});

// --- library fallback and the search time limit

test('empty document search with fallback on: the library page is retrieved and marked', async () => {
  const { pipeline, calls } = makeFakes({ searchResults: [] });
  const trace = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', { libraryFallback: true, skipQueryRewrite: true });
  assert.equal(calls.library, 1);
  assert.equal(trace.fromLibrary, true);
  assert.equal(trace.retrieved[0].metadata?.article_title, 'Water purification');
});

test('fallback off (the eval default): the library is never asked', async () => {
  const { pipeline, calls } = makeFakes({ searchResults: [] });
  const trace = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', { skipQueryRewrite: true });
  assert.equal(calls.library, 0);
  assert.equal(trace.fromLibrary, undefined);
});

test('documents found: the library is not asked', async () => {
  const { pipeline, calls } = makeFakes({ searchResults: [{ text: 'kb body', score: 0.9, metadata: { full_title: 'KB' } }] });
  await pipeline.buildPrompt(userTurn, 'llama3.1:8b', { libraryFallback: true, skipQueryRewrite: true });
  assert.equal(calls.library, 0);
});

test('retrieval switched off still gets the library when fallback is on', async () => {
  const { pipeline, calls } = makeFakes();
  const trace = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', { skipRetrieval: true, libraryFallback: true });
  assert.equal(calls.search, 0);
  assert.equal(calls.library, 1);
  assert.equal(trace.fromLibrary, true);
});

test('a slow search is abandoned at the limit; after two late searches in a row the next chat skips it', async () => {
  const { pipeline, calls } = makeFakes({ searchDelayMs: 400, libraryPage: null });
  const opts = { searchTimeoutMs: 50, skipQueryRewrite: true };
  const t0 = Date.now();
  const first = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', opts);
  assert.ok(Date.now() - t0 < 350);
  assert.equal(first.searchTimedOut, true);
  const second = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', opts);
  assert.equal(second.searchTimedOut, true, 'one late search is not a pattern: the second chat tries again');
  const third = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', opts);
  assert.equal(third.searchTimedOut, undefined, 'skipped, not timed out again');
  assert.equal(calls.search, 2, 'the third chat does not start a search at all');
});

test('one late search followed by one in time does not switch document search off', async () => {
  const { pipeline, calls, state } = makeFakes({ searchDelayMs: 400, libraryPage: null });
  const opts = { searchTimeoutMs: 50, skipQueryRewrite: true };
  assert.equal((await pipeline.buildPrompt(userTurn, 'llama3.1:8b', opts)).searchTimedOut, true);
  state.searchDelayMs = 5;
  assert.equal((await pipeline.buildPrompt(userTurn, 'llama3.1:8b', opts)).searchTimedOut, undefined);
  assert.equal(calls.search, 2);
  assert.equal(pipeline.lateStreak, 0, 'a search in time resets the streak');
});

test('loading the embedder does not count against the search limit', async () => {
  const { pipeline, calls } = makeFakes({ warmDelayMs: 300, searchDelayMs: 10, libraryPage: null });
  const trace = await pipeline.buildPrompt(userTurn, 'llama3.1:8b', { searchTimeoutMs: 100, skipQueryRewrite: true });
  assert.equal(calls.warm, 1);
  assert.equal(calls.search, 1);
  assert.equal(trace.searchTimedOut, undefined);
});

test('a place answer comes first and is marked', async () => {
  const { pipeline } = makeFakes();
  const p = new RagPipeline({
    ...(pipeline as unknown as { deps: PipelineDeps }).deps,
    places: { ground: async () => ({ text: 'Leith is 3 km north of Edinburgh.', score: 0.9, metadata: { origin: 'places' } }) },
  });
  const trace = await p.buildPrompt([{ role: 'user', content: 'Where is Leith?' }], 'llama3.1:8b', { placeLookup: true });
  assert.equal(trace.fromPlaces, true);
  assert.equal(trace.retrieved[0].metadata?.origin, 'places');
  assert.equal(trace.retrieved.length, 2);
});

test('a small model gets at most two chunks', async () => {
  const many = Array.from({ length: 5 }, (_, i) => ({ text: `chunk ${i}`, score: 0.9 - i / 100, metadata: { full_title: `D${i}` } }));
  const { pipeline } = makeFakes({ searchResults: many });
  const p = new RagPipeline({ ...(pipeline as unknown as { deps: PipelineDeps }).deps, parameterSize: async () => '1.2B' });
  const trace = await p.buildPrompt(userTurn, 'llama3.2:1b', {});
  assert.equal(trace.contextLimits.maxResults, 2);
  assert.equal(trace.injected.length, 2);
});
