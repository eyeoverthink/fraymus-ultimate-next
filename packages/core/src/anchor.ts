// The receipt chain, anchored in the database. The log on disk proves each record and its order;
// the database keeps the newest record's seq and hash, so cutting records off the end of the log
// (the one change a chain can't see by itself) stops the core from starting.

import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import type { Receipt } from '../../contracts/src/types.ts';
import { createSigner, loadSigner, openLog, verifyLog, type ReceiptLog, type RecordDraft, type SavedKey, type Signer } from '../../receipts/src/index.ts';
import type { Db } from './db.ts';

export interface AnchoredChain {
  signer: Signer;
  log: ReceiptLog;
  append(draft: RecordDraft): Promise<Receipt>;
  head(): { seq: number; hash: string } | null;
}

async function loadOrCreateKey(file: string): Promise<Signer> {
  if (existsSync(file)) return loadSigner(JSON.parse(readFileSync(file, 'utf8')) as SavedKey);
  const signer = await createSigner({ exportable: true });
  writeFileSync(file, JSON.stringify(await signer.save!()) + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
  return signer;
}

export async function openAnchoredChain(dataDir: string, db: Db): Promise<AnchoredChain> {
  mkdirSync(join(dataDir, 'keys'), { recursive: true, mode: 0o700 });
  const signer = await loadOrCreateKey(join(dataDir, 'keys', 'receipts.key.json'));
  // The public half on its own, for the installer and anyone checking receipts: never the private key.
  writeFileSync(join(dataDir, 'keys', 'receipts.pub'), signer.publicKey + '\n', { mode: 0o644 });
  const file = join(dataDir, 'receipts', 'chain.jsonl');
  const log = await openLog(file, signer); // refuses a log that does not verify

  const stored = db.prepare('SELECT seq, hash FROM chain_head WHERE id = 1').get() as { seq: number; hash: string } | undefined;
  if (stored) {
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const { records } = await verifyLog(text, signer.publicKey);
    const atStored = records.find((r) => r.seq === stored.seq);
    if (!atStored || atStored.hash !== stored.hash) {
      throw new Error(
        `The receipt log is missing records: the database says record ${stored.seq} (${stored.hash.slice(0, 14)}…) is in it, but the log ${atStored ? 'has a different one there' : `ends at record ${records.at(-1)?.seq ?? 0}`}.`,
      );
    }
  }
  const saveHead = (r: Receipt) =>
    db.prepare('INSERT INTO chain_head (id, seq, hash) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET seq = excluded.seq, hash = excluded.hash').run(r.seq, r.hash);
  const current = log.head();
  if (current) saveHead(current); // the log may be one record ahead after a crash between append and save

  return {
    signer,
    log,
    async append(draft) {
      const r = await log.append(draft);
      saveHead(r);
      return r;
    },
    head() {
      const h = log.head();
      return h ? { seq: h.seq, hash: h.hash } : null;
    },
  };
}
