// Fraymus Ultimate's run_shell receipt log (storage/agent-shell/receipts.jsonl) brought into the
// signed chain.
//
// Those receipts are chained by SHA-256 but not signed. The check below is the same rule as
// verifyReceipts in admin/app/utils/agent_tools/run_shell.ts: each line's receipt_sha256 is the
// SHA-256 of the line without that field, and `prev` is the receipt before it (64 zeros first).
// Importing checks that whole chain first, then seals one TOOL_RESULT record per receipt whose
// `what` names the old receipt's hash. The old hash covers every field of the old receipt, so the
// signed chain anchors it exactly; verifyImport checks both chains and that they line up.

import { createHash } from 'node:crypto';
import type { Receipt } from '../../contracts/src/types.ts';
import { sealRecord, verifyRecords, type Signer, type VerifyResult } from './chain.ts';

export const SHELL_RECEIPT_GENESIS = '0'.repeat(64);

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export interface ShellReceipt {
  ts: string;
  command: string;
  command_sha256: string;
  exit_code: number | null;
  timed_out: boolean;
  duration_ms: number;
  stdout_sha256: string;
  stderr_sha256: string;
  stdout_bytes: number;
  stderr_bytes: number;
  stdout_head: string;
  stderr_head: string;
  prev: string;
  receipt_sha256: string;
}

/** Index of the first bad line, or -1 when the chain is intact. Same rule as run_shell.ts. */
export function verifyShellReceipts(lines: string[]): number {
  let prev = SHELL_RECEIPT_GENESIS;
  for (const [i, line] of lines.entries()) {
    try {
      const { receipt_sha256: got, ...base } = JSON.parse(line) as ShellReceipt;
      if (base.prev !== prev || sha256(JSON.stringify(base)) !== got) return i;
      prev = got;
    } catch {
      return i;
    }
  }
  return -1;
}

export function shellLines(text: string): string[] {
  return text.split('\n').filter((l) => l.trim() !== '');
}

/** The `what` text of an imported receipt. Starts with the old hash so the two can be matched. */
export function importedWhat(r: ShellReceipt): string {
  const exit = r.timed_out ? 'timed out' : `exit ${r.exit_code}`;
  return `run_shell receipt ${r.receipt_sha256} (${exit}, command sha256 ${r.command_sha256})`;
}

export interface ImportOptions {
  who?: string;
  /** Chain to continue; leave out to start a new one. */
  after?: Receipt | null;
}

/** Checks the old chain, then seals one record per old receipt, in order, at the old receipt's time. */
export async function importShellReceipts(text: string, signer: Signer, opts: ImportOptions = {}): Promise<Receipt[]> {
  const lines = shellLines(text);
  const bad = verifyShellReceipts(lines);
  if (bad !== -1) throw new Error(`run_shell receipt log does not verify at line ${bad + 1}; nothing was imported.`);
  const out: Receipt[] = [];
  let prev = opts.after ?? null;
  for (const line of lines) {
    const r = JSON.parse(line) as ShellReceipt;
    const sealed = await sealRecord({ type: 'TOOL_RESULT', what: importedWhat(r), who: opts.who ?? 'run_shell (imported)' }, prev, signer, r.ts);
    out.push(sealed);
    prev = sealed;
  }
  return out;
}

/** Both chains verify, and record i of the signed chain names old receipt i at its time. */
export async function verifyImport(records: Receipt[], shellText: string, publicKey: string): Promise<VerifyResult> {
  const lines = shellLines(shellText);
  const bad = verifyShellReceipts(lines);
  if (bad !== -1) return { ok: false, count: 0, head: '', reason: `The run_shell log does not verify at line ${bad + 1}.`, badIndex: bad };
  const signed = await verifyRecords(records, publicKey, records[0]?.seq ?? 1);
  if (!signed.ok) return signed;
  if (records.length !== lines.length) return { ok: false, count: 0, head: signed.head, reason: 'The two logs hold a different number of receipts.' };
  for (const [i, line] of lines.entries()) {
    const r = JSON.parse(line) as ShellReceipt;
    if (records[i].what !== importedWhat(r) || records[i].at !== r.ts || records[i].type !== 'TOOL_RESULT') {
      return { ok: false, count: i, head: signed.head, reason: 'A signed record does not match its run_shell receipt.', badIndex: i };
    }
  }
  return signed;
}
