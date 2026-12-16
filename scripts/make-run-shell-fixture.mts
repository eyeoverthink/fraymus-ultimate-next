// Rebuilds packages/receipts/test/fixtures/fraymus-ultimate-run-shell-receipts.jsonl with Fraymus Ultimate's
// own makeReceipt, so the fixture is what that code really writes.
//
// Run from the admin folder of a fraymus-ultimate checkout (it needs that folder's node_modules):
//   cd /path/to/fraymus-ultimate/admin
//   node --import ts-node-maintained/register/esm /path/to/fraymus-ultimate-next/scripts/make-run-shell-fixture.mts > out.jsonl
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const mod = await import(pathToFileURL(resolve('app/utils/agent_tools/run_shell.js')).href);
const { makeReceipt, verifyReceipts, RECEIPT_GENESIS } = mod;
const runs = [
  { ts: '2026-12-13T18:02:11.104Z', command: 'ls -la /work', exit_code: 0, timed_out: false, duration_ms: 812, stdout: 'total 8\ndrwxrwxrwt 2 nobody nogroup 40 Dec 13 18:02 .\n', stderr: '' },
  { ts: '2026-12-13T18:03:40.551Z', command: 'python3 -c "print(2**64)"', exit_code: 0, timed_out: false, duration_ms: 1204, stdout: '18446744073709551616\n', stderr: '' },
  { ts: '2026-12-13T18:05:02.007Z', command: 'curl -s https://example.com', exit_code: 6, timed_out: false, duration_ms: 455, stdout: '', stderr: 'curl: (6) Could not resolve host: example.com\n' },
  { ts: '2026-12-13T18:07:19.930Z', command: 'sleep 40', exit_code: null, timed_out: true, duration_ms: 30001, stdout: '', stderr: '' },
  { ts: '2026-12-13T18:09:55.318Z', command: "echo 'héllo — ünïcode ✓' | wc -c", exit_code: 0, timed_out: false, duration_ms: 640, stdout: '24\n', stderr: '' },
];
let prev = RECEIPT_GENESIS;
const lines: string[] = [];
for (const r of runs) {
  const rec = makeReceipt(r, prev);
  lines.push(JSON.stringify(rec));
  prev = rec.receipt_sha256;
}
if (verifyReceipts(lines) !== -1) throw new Error('fixture does not verify with the original code');
process.stdout.write(lines.join('\n') + '\n');
