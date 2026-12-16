// Step 10: the runtime's memory and flygnn tools, and how the one policy treats them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flygnnToolHandlers, memoryToolHandlers, MEMORY_TOOL_SCHEMAS, FLYGNN_TOOL_SCHEMAS } from '../src/tools/memory.ts';
import { policy, profileAllows, READ_TOOLS } from '../src/runtime.ts';
import { classifyToolCall } from '../src/duet/risk.ts';

const ctx = { signal: AbortSignal.timeout(5000) };

test('recall says what memory holds and that it is not proof; retain passes context and tags', async () => {
  const stored: unknown[] = [];
  const h = memoryToolHandlers({
    recall: async (q) => (q === 'none' ? [] : [{ text: 'Vaughn prefers PRs per author.' }]),
    reflect: async () => ({ text: 'He likes small PRs.' }),
    retain: async (item) => void stored.push(item),
  });
  const r = await h.memory_recall({ query: 'PRs' }, ctx);
  assert.equal(r.ok, true);
  assert.match(r.content, /not proof/);
  assert.match(r.content, /1\. Vaughn prefers PRs per author\./);
  assert.equal((await h.memory_recall({ query: 'none' }, ctx)).content, 'Nothing in memory about that.');
  assert.equal((await h.memory_recall({}, ctx)).ok, false);
  assert.match((await h.memory_reflect({ query: 'PRs' }, ctx)).content, /small PRs/);
  assert.equal((await h.memory_retain({ content: ' Step 10 passed. ', context: 'job 7', tags: ['project:fraymus', 3] }, ctx)).ok, true);
  assert.deepEqual(stored, [{ content: 'Step 10 passed.', context: 'job 7', tags: ['project:fraymus'] }]);
});

test('a memory service that fails or refuses tells the model to carry on without it', async () => {
  const h = memoryToolHandlers({
    recall: async () => {
      throw new Error('Hindsight is not reachable');
    },
    reflect: async () => ({ text: '' }),
    retain: async () => {
      throw new Error('Not stored: it looks like it contains an API key');
    },
  });
  const r = await h.memory_recall({ query: 'x' }, ctx);
  assert.equal(r.ok, false);
  assert.match(r.content, /not available and carry on without it/);
  assert.match((await h.memory_retain({ content: 'sk-…' }, ctx)).content, /API key/);
});

test('flygnn tools map onto the service, and learn takes only observe or reinforce', async () => {
  const calls: Array<[string, unknown]> = [];
  const h = flygnnToolHandlers({ call: async (tool, args) => (calls.push([tool, args]), { tool }) });
  assert.match((await h.flygnn_associate({ word: 'rain', k: 3 }, ctx)).content, /not a fact/);
  await h.flygnn_predict({ word: 'rain', k: 0 }, ctx);
  await h.flygnn_prime({ words: ['rain', 'wet'] }, ctx);
  await h.flygnn_learn({ kind: 'observe', from: 'rain', to: 'wet' }, ctx);
  await h.flygnn_learn({ kind: 'reinforce', word: 'rain', reward: 0.2 }, ctx);
  assert.equal((await h.flygnn_learn({ kind: 'export' }, ctx)).ok, false);
  assert.deepEqual(calls, [
    ['associate', { word: 'rain', k: 3 }],
    ['predict', { word: 'rain' }],
    ['prime', { words: ['rain', 'wet'] }],
    ['observe', { from: 'rain', to: 'wet' }],
    ['reinforce', { word: 'rain', reward: 0.2 }],
  ]);
});

test('policy: reads run, retain and learn wait for the owner unless the job runs in full mode', () => {
  const names = [...MEMORY_TOOL_SCHEMAS, ...FLYGNN_TOOL_SCHEMAS].map((s) => s.function.name);
  const known = new Set(names);
  for (const n of ['memory_recall', 'memory_reflect', 'flygnn_associate', 'flygnn_predict', 'flygnn_prime']) {
    assert.equal(classifyToolCall(n, {}).level, 'low', n);
    assert.ok(READ_TOOLS.has(n), n);
    assert.equal(policy('duet', 'supervised', n, {}, known).rule, 'allow', n);
  }
  for (const n of ['memory_retain', 'flygnn_learn']) {
    assert.equal(classifyToolCall(n, {}).level, 'high', n);
    assert.ok(!READ_TOOLS.has(n), n);
    assert.equal(policy('duet', 'supervised', n, {}, known).rule, 'ask', n);
    assert.equal(policy('duet', 'full', n, {}, known).rule, 'allow', n);
    assert.equal(policy('duet', 'ask', n, {}, known).rule, 'ask', n);
  }
  assert.equal(classifyToolCall('memory_retain', {}).reason, 'stores a memory every agent on this box will read');
  // plan mode only reads reference: recall yes, reflect (uses a model) and writes no
  assert.equal(profileAllows('duet', 'plan', 'memory_recall'), true);
  assert.equal(profileAllows('duet', 'plan', 'memory_reflect'), false);
  assert.equal(policy('duet', 'plan', 'memory_retain', {}, known).rule, 'deny');
  // grok researches and reads memory but never writes it; dot only recalls
  assert.equal(profileAllows('grok', 'supervised', 'memory_reflect'), true);
  assert.equal(profileAllows('grok', 'supervised', 'memory_retain'), false);
  assert.equal(profileAllows('grok', 'full', 'flygnn_learn'), false);
  assert.equal(profileAllows('dot', 'supervised', 'memory_recall'), true);
  assert.equal(profileAllows('dot', 'supervised', 'memory_retain'), false);
  assert.equal(profileAllows('claude', 'supervised', 'memory_retain'), true);
});
