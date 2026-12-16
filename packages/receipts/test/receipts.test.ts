import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validate } from '../../contracts/src/index.ts';
import {
  GENESIS_HASH, createSigner, loadSigner, sealRecord, verifyRecords, serializeRecord, verifyLog, openLog,
  verifyShellReceipts, shellLines, importShellReceipts, verifyImport, importedWhat, type Signer,
} from '../src/index.ts';
import type { Receipt, ReceiptType } from '../../contracts/src/types.ts';

const legacyText = readFileSync(new URL('./fixtures/fraymus-ultimate-run-shell-receipts.jsonl', import.meta.url), 'utf8');
const TYPES: ReceiptType[] = ['AGENT_TURN', 'TOOL_CALL', 'TOOL_RESULT', 'MODEL_RECEIPT', 'CHECKPOINT', 'INTENT', 'APPROVAL', 'INSTALL', 'UNINSTALL', 'UPDATE'];

async function chain(signer: Signer, n: number): Promise<Receipt[]> {
  const out: Receipt[] = [];
  const t0 = Date.parse('2026-12-16T00:00:00Z');
  for (let i = 0; i < n; i++) {
    out.push(await sealRecord(
      { type: TYPES[i % TYPES.length], what: `step ${i}: installed nomad_kiwix_server — ünïcode ✓`, who: i % 2 ? 'owner' : 'maestro' },
      out.at(-1) ?? null, signer, new Date(t0 + i * 1000).toISOString(),
    ));
  }
  return out;
}

const toLog = (records: Receipt[]) => records.map(serializeRecord).join('\n') + '\n';

test('a chain of 1,000 records verifies, and every record matches the receipt contract', async () => {
  const signer = await createSigner();
  const records = await chain(signer, 1000);
  const r = await verifyRecords(records, signer.publicKey);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.count, 1000);
  assert.equal(r.head, records[999].hash);
  assert.equal(records[0].prevHash, GENESIS_HASH);
  for (const rec of records) assert.ok(validate('receipt', rec).ok, `seq ${rec.seq}`);
  const log = await verifyLog(toLog(records), signer.publicKey);
  assert.equal(log.ok, true, log.reason);
  assert.equal(log.count, 1000);
});

test('changing any byte of any record in a log makes it fail', async () => {
  const signer = await createSigner();
  const text = toLog(await chain(signer, 4));
  assert.equal((await verifyLog(text, signer.publicKey)).ok, true);
  let tried = 0;
  for (let i = 0; i < text.length; i++) {
    // Swap this byte for a different one: a digit for a digit, a letter for a letter, anything else for 'x'.
    const c = text[i];
    const swap = /[0-9]/.test(c) ? String((Number(c) + 1) % 10) : /[a-z]/.test(c) ? (c === 'z' ? 'a' : String.fromCharCode(c.charCodeAt(0) + 1)) : /[A-Z]/.test(c) ? (c === 'Z' ? 'A' : String.fromCharCode(c.charCodeAt(0) + 1)) : c === 'x' ? 'y' : 'x';
    const changed = text.slice(0, i) + swap + text.slice(i + 1);
    const r = await verifyLog(changed, signer.publicKey);
    assert.equal(r.ok, false, `changing byte ${i} (${JSON.stringify(c)} -> ${JSON.stringify(swap)}) still verified`);
    tried++;
  }
  assert.equal(tried, text.length);
});

test('changing any byte of a 1,000-record log is caught (300 spread-out positions)', async () => {
  const signer = await createSigner();
  const text = toLog(await chain(signer, 1000));
  const step = Math.floor(text.length / 300);
  for (let i = 0; i < text.length; i += step) {
    const swap = text[i] === 'a' ? 'b' : 'a';
    const r = await verifyLog(text.slice(0, i) + swap + text.slice(i + 1), signer.publicKey);
    assert.equal(r.ok, false, `byte ${i}`);
  }
});

test('removing, reordering or adding a record fails; so does another key', async () => {
  const signer = await createSigner();
  const records = await chain(signer, 10);
  const without = [...records.slice(0, 4), ...records.slice(5)];
  assert.equal((await verifyRecords(without, signer.publicKey)).ok, false);
  const swapped = [...records];
  [swapped[3], swapped[4]] = [swapped[4], swapped[3]];
  assert.equal((await verifyRecords(swapped, signer.publicKey)).ok, false);
  const extra = records.map((r, i) => (i === 2 ? { ...r, note: 'hi' } : r)) as Receipt[];
  assert.equal((await verifyRecords(extra, signer.publicKey)).badIndex, 2);
  const other = await createSigner();
  assert.equal((await verifyRecords(records, other.publicKey)).ok, false);
  // A record forged with another key and re-linked still fails on the key check.
  const forged = await sealRecord({ type: 'APPROVAL', what: 'approved run_shell', who: 'owner' }, records[9], other, records[9].at);
  assert.equal((await verifyRecords([...records, forged], signer.publicKey)).badIndex, 10);
  // Truncating the tail is the one change a chain alone can't see: the head hash must be kept elsewhere.
  const truncated = await verifyRecords(records.slice(0, 7), signer.publicKey);
  assert.equal(truncated.ok, true);
  assert.notEqual(truncated.head, records[9].hash);
});

test('a saved key loads again and keeps the same chain going', async () => {
  const first = await createSigner({ exportable: true });
  const saved = await first.save!();
  const again = await loadSigner(saved);
  assert.equal(again.keyId, first.keyId);
  const a = await chain(first, 3);
  const b = await sealRecord({ type: 'CHECKPOINT', what: 'after restart', who: 'core' }, a[2], again, '2026-12-16T01:00:00Z');
  assert.equal((await verifyRecords([...a, b], first.publicKey)).ok, true);
  const stranger = await (await createSigner({ exportable: true })).save!();
  await assert.rejects(loadSigner({ publicKey: saved.publicKey, privateKey: stranger.privateKey }), /does not match/);
  const plain = await createSigner();
  assert.equal('save' in plain, false);
});

test('the file log appends in order under concurrent writes and refuses a tampered file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fraymus-receipts-'));
  try {
    const file = join(dir, 'receipts', 'chain.jsonl');
    const signer = await createSigner();
    const log = await openLog(file, signer);
    await Promise.all(Array.from({ length: 50 }, (_, i) => log.append({ type: 'TOOL_CALL', what: `call ${i}`, who: 'maestro' })));
    const text = readFileSync(file, 'utf8');
    const r = await verifyLog(text, signer.publicKey);
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.count, 50);
    assert.deepEqual(r.records.map((x) => x.seq), Array.from({ length: 50 }, (_, i) => i + 1));
    const reopened = await openLog(file, signer);
    assert.equal(reopened.head()?.seq, 50);
    await reopened.append({ type: 'CHECKPOINT', what: 'reopened', who: 'core' });
    assert.equal((await verifyLog(readFileSync(file, 'utf8'), signer.publicKey)).count, 51);
    writeFileSync(file, readFileSync(file, 'utf8').replace('call 7', 'call 8'));
    await assert.rejects(openLog(file, signer), /does not verify/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the sample log made by Fraymus Ultimate\'s own run_shell code verifies with the ported rule', () => {
  const lines = shellLines(legacyText);
  assert.equal(lines.length, 5);
  assert.equal(verifyShellReceipts(lines), -1);
  const edited = lines.map((l, i) => (i === 2 ? l.replace('"exit_code":6', '"exit_code":0') : l));
  assert.equal(verifyShellReceipts(edited), 2);
  assert.equal(verifyShellReceipts([lines[0], ...lines.slice(2)]), 1);
});

test('existing run_shell receipts import into the signed chain and verify', async () => {
  const signer = await createSigner();
  const records = await importShellReceipts(legacyText, signer);
  assert.equal(records.length, 5);
  const r = await verifyImport(records, legacyText, signer.publicKey);
  assert.equal(r.ok, true, r.reason);
  for (const [i, line] of shellLines(legacyText).entries()) {
    const old = JSON.parse(line);
    assert.equal(records[i].at, old.ts);
    assert.ok(records[i].what.startsWith(`run_shell receipt ${old.receipt_sha256}`));
    assert.equal(records[i].what, importedWhat(old));
  }
  assert.equal(records[3].what.includes('timed out'), true);
  // Imported records continue an existing chain too.
  const head = await sealRecord({ type: 'CHECKPOINT', what: 'box started', who: 'core' }, null, signer, '2026-12-13T18:00:00Z');
  const continued = await importShellReceipts(legacyText, signer, { after: head });
  assert.equal((await verifyRecords([head, ...continued], signer.publicKey)).ok, true);
});

test('an edited run_shell log is refused before anything is imported, and a mismatch is caught after', async () => {
  const signer = await createSigner();
  const edited = legacyText.replace('ls -la /work', 'rm -rf /work');
  await assert.rejects(importShellReceipts(edited, signer), /does not verify at line 1/);
  const records = await importShellReceipts(legacyText, signer);
  const other = shellLines(legacyText).slice(0, 4).join('\n') + '\n';
  assert.equal((await verifyImport(records, other, signer.publicKey)).ok, false);
  assert.equal((await verifyImport(records, edited, signer.publicKey)).ok, false);
});
