// A receipt log on disk: one JSON line per record, appended one at a time so concurrent writers
// in this process keep the chain, and checked in full when opened.

import { appendFile, readFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Receipt } from '../../contracts/src/types.ts';
import { sealRecord, serializeRecord, verifyLog, type RecordDraft, type Signer } from './chain.ts';

export interface ReceiptLog {
  readonly file: string;
  /** Seals and appends one record; resolves with it once it is on disk. */
  append(draft: RecordDraft, at?: string): Promise<Receipt>;
  head(): Receipt | null;
}

/** Opens (or starts) a log. Refuses to open one that does not verify against the signer's key. */
export async function openLog(file: string, signer: Signer): Promise<ReceiptLog> {
  await mkdir(dirname(file), { recursive: true });
  let text = '';
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const check = await verifyLog(text, signer.publicKey);
  if (!check.ok) throw new Error(`${file} does not verify: ${check.reason} (line ${(check.badIndex ?? 0) + 1})`);
  let last: Receipt | null = check.records.at(-1) ?? null;
  let tail: Promise<unknown> = Promise.resolve();
  return {
    file,
    head: () => last,
    append(draft, at = new Date().toISOString()) {
      const run = tail.then(async () => {
        const r = await sealRecord(draft, last, signer, at);
        await appendFile(file, serializeRecord(r) + '\n', { mode: 0o600 });
        last = r;
        return r;
      });
      tail = run.catch(() => undefined);
      return run;
    },
  };
}
