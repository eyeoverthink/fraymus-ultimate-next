// Step 10: the Hindsight client, the secret guard, the verify.sh port and the flygnn client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FlygnnClient, HindsightClient, MemoryError, refuseToRetain, verifyMemory } from '../src/index.ts';
import { fakeFlygnn, fakeHindsight } from './fake_hindsight.ts';

test('retain makes the bank once, then recall and reflect find the fact', async () => {
  const hs = await fakeHindsight();
  try {
    const c = new HindsightClient({ url: hs.url + '/', apiKey: hs.key });
    assert.equal(await c.health(), true);
    assert.deepEqual(await c.recall('anything'), []); // no bank yet: nothing retained, not an error
    await c.retain([{ content: 'Vaughn prefers PRs per author.', tags: ['project:fraymus'] }]);
    await c.retain([{ content: 'The VPS runs Ollama on port 11434.' }]);
    assert.equal(hs.seen.filter((s) => s.method === 'PUT').length, 1);
    const hits = await c.recall('How does Vaughn like PRs?');
    assert.equal(hits[0].text, 'Vaughn prefers PRs per author.');
    assert.deepEqual(hits[0].tags, ['project:fraymus']);
    assert.match((await c.reflect('PRs Vaughn')).text, /per author/);
    assert.ok(hs.seen.filter((s) => s.path !== '/health').every((s) => s.auth === `Bearer ${hs.key}`));
  } finally {
    await hs.close();
  }
});

test('a wrong key, a bad bank name and a down service are reported, not hidden', async () => {
  const hs = await fakeHindsight();
  try {
    const bad = new HindsightClient({ url: hs.url, apiKey: 'wrong' });
    await assert.rejects(bad.recall('x'), (e: unknown) => e instanceof MemoryError && /refused the API key \(HTTP 401\)/.test(e.message));
    await assert.rejects(bad.retain([{ content: 'x' }]), /refused the API key/);
    assert.throws(() => new HindsightClient({ url: hs.url, apiKey: 'k', bank: '../other' }), /bank name/);
  } finally {
    await hs.close();
  }
  const down = new HindsightClient({ url: 'http://127.0.0.1:1', apiKey: 'k' });
  assert.equal(await down.health(), false);
  await assert.rejects(down.recall('x'), /not reachable/);
});

test('secrets never go into the shared memory; ordinary facts do', () => {
  const refused = [
    '-----BEGIN OPENSSH PRIVATE KEY----- abc',
    'use sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345',
    'token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    'slack xoxb-123456789012-abcdefghij',
    'AKIAABCDEFGHIJKLMNOP is the key',
    'AIzaSyA1234567890abcdefghijklmnopqrstuv',
    'hsk_abcdefghijklmnopqrstuvwx',
    'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    'the password: hunter22hunter',
    'API_KEY=abcdef123456',
    'card 4111 1111 1111 1111',
  ];
  for (const t of refused) assert.ok(refuseToRetain(t), t);
  for (const t of ['Vaughn prefers PRs per author.', 'Step 9 passed on 2026-12-16 with 546 tests.', 'The password manager is 1Password.', 'Port 8380 is the core.', 'Run 1765900000001 finished.'])
    assert.equal(refuseToRetain(t), null, t);
  assert.match(refuseToRetain('my value Zq9-generated-secret-value here', ['Zq9-generated-secret-value'])!, /own secrets/);
});

test('verify.sh port: health, the key enforced, retain then recall of a marker', async () => {
  const hs = await fakeHindsight();
  try {
    const good = await verifyMemory({ url: hs.url, apiKey: hs.key, marker: 'fraymus-memory verify marker 1765900000' });
    assert.equal(good.ok, true, JSON.stringify(good.lines));
    assert.deepEqual(good.lines.map((l) => l.check), ['health', 'recall without the key is refused', 'retain (waits until stored)', 'recall returns the retained memory']);
    assert.match(good.lines[3].detail, /marker number found/);
    const wrong = await verifyMemory({ url: hs.url, apiKey: 'wrong' });
    assert.equal(wrong.ok, false);
    assert.deepEqual(wrong.lines.filter((l) => !l.ok).map((l) => l.check), ['retain (waits until stored)', 'recall returns the retained memory']);
  } finally {
    await hs.close();
  }
  const none = await verifyMemory({ url: 'http://127.0.0.1:1', apiKey: 'k' });
  assert.equal(none.ok, false);
  assert.match(none.lines[0].detail, /unreachable/);
});

test('flygnn client: tools, reads, unknown words and read-only replicas come back as flygnn said', async () => {
  const fly = await fakeFlygnn({ readOnly: true });
  try {
    const c = new FlygnnClient({ url: fly.url });
    const t = await c.tools();
    assert.equal(t.readOnly, true);
    assert.equal(t.tools.length, 6);
    assert.deepEqual(await c.call('associate', { word: 'rain' }), { word: 'rain', own: 0.715, ranking: [{ word: 'umbrella', readout: 0.292 }] });
    await assert.rejects(c.call('associate', { word: 'snow' }), (e: unknown) => e instanceof MemoryError && e.status === 404);
    await assert.rejects(c.call('observe', { from: 'rain', to: 'wet' }), (e: unknown) => e instanceof MemoryError && e.status === 403);
    await assert.rejects(c.call('delete', {}), (e: unknown) => e instanceof MemoryError && e.status === 404);
  } finally {
    await fly.close();
  }
});
