// One signed receipt chain for the whole system.
//
// Ported from the Scott OS workspace (src/chain.ts), which matches Agent Factory's ledger:
// canonical JSON with sorted keys, SHA-256 over it, each record carrying the previous record's
// hash, and an Ed25519 signature over the hash. Web Crypto only, so it runs in Node 22+ and the
// browser. Changes from the port: the record types are the wider fraymus-receipt/1 set, keys can
// be saved and loaded so a box keeps one chain across restarts, signatures must be canonical
// base64, and records must hold exactly the receipt fields.

import type { Receipt, ReceiptType } from '../../contracts/src/types.ts';

/** Same genesis value as Agent Factory's ledger and Scott OS. */
export const GENESIS_HASH = '0x' + '0'.repeat(64);

export const RECEIPT_FIELDS = ['seq', 'type', 'what', 'who', 'at', 'prevHash', 'hash', 'signature', 'keyId'] as const;

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const obj = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + canonicalJson(obj[k]))
      .join(',') +
    '}'
  );
}

const utf8 = (s: string) => new TextEncoder().encode(s);

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** True only for base64 that re-encodes to itself, so two spellings of one signature can't both pass. */
export function isCanonicalBase64(b64: string): boolean {
  try {
    return toBase64(fromBase64(b64)) === b64;
  } catch {
    return false;
  }
}

export async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', utf8(text)));
}

export const shortHash = (hash: string) => hash.replace(/^0x/, '').slice(0, 6);

export interface Signer {
  keyId: string;
  /** Raw public key, base64. */
  publicKey: string;
  sign(message: string): Promise<string>;
}

/** A signer's keys in a form that can be written to disk (mode 600) and loaded again. */
export interface SavedKey {
  publicKey: string;
  /** PKCS#8 private key, base64. */
  privateKey: string;
}

export async function keyIdFor(publicKey: string): Promise<string> {
  return (await sha256Hex(publicKey)).slice(0, 16);
}

async function signerFrom(privateKey: CryptoKey, publicKey: string): Promise<Signer> {
  return {
    keyId: await keyIdFor(publicKey),
    publicKey,
    async sign(message) {
      return toBase64(await crypto.subtle.sign({ name: 'Ed25519' }, privateKey, utf8(message)));
    },
  };
}

/** A new key. With `exportable: false` (the default) the private key can never leave memory. */
export async function createSigner(opts: { exportable?: boolean } = {}): Promise<Signer & { save?: () => Promise<SavedKey> }> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, opts.exportable ?? false, ['sign', 'verify'])) as CryptoKeyPair;
  const publicKey = toBase64(await crypto.subtle.exportKey('raw', pair.publicKey));
  const signer = await signerFrom(pair.privateKey, publicKey);
  if (!opts.exportable) return signer;
  return {
    ...signer,
    async save() {
      return { publicKey, privateKey: toBase64(await crypto.subtle.exportKey('pkcs8', pair.privateKey)) };
    },
  };
}

/** Loads a saved key and checks the private half belongs to the public half. */
export async function loadSigner(saved: SavedKey): Promise<Signer> {
  const privateKey = await crypto.subtle.importKey('pkcs8', fromBase64(saved.privateKey), { name: 'Ed25519' }, false, ['sign']);
  const publicKey = await crypto.subtle.importKey('raw', fromBase64(saved.publicKey), { name: 'Ed25519' }, false, ['verify']);
  const probe = utf8('fraymus key check');
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, privateKey, probe);
  if (!(await crypto.subtle.verify({ name: 'Ed25519' }, publicKey, sig, probe))) {
    throw new Error('The saved private key does not match its public key.');
  }
  return signerFrom(privateKey, saved.publicKey);
}

export interface RecordDraft {
  type: ReceiptType;
  what: string;
  who: string;
}

/** The fields the hash covers: everything except `hash` and `signature`. */
export function recordBody(r: Omit<Receipt, 'hash' | 'signature'>) {
  return { seq: r.seq, type: r.type, what: r.what, who: r.who, at: r.at, prevHash: r.prevHash, keyId: r.keyId };
}

export async function sealRecord(
  draft: RecordDraft,
  previous: Receipt | null,
  signer: Signer,
  at: string,
  firstSeq = 1,
): Promise<Receipt> {
  const body = recordBody({
    seq: previous ? previous.seq + 1 : firstSeq,
    type: draft.type,
    what: draft.what,
    who: draft.who,
    at,
    prevHash: previous ? previous.hash : GENESIS_HASH,
    keyId: signer.keyId,
  });
  const hash = '0x' + (await sha256Hex(canonicalJson(body)));
  return { ...body, hash, signature: await signer.sign(hash) };
}

export interface VerifyResult {
  ok: boolean;
  count: number;
  head: string;
  reason?: string;
  badSeq?: number;
  /** Index of the first bad record or line, oldest first. */
  badIndex?: number;
}

/**
 * Checks a chain, oldest record first, against a pinned public key: field set, order, links,
 * each hash and each signature. The first record must have seq `firstSeq`.
 */
export async function verifyRecords(records: Receipt[], publicKey: string, firstSeq = 1): Promise<VerifyResult> {
  const fail = (reason: string, i: number): VerifyResult => ({
    ok: false,
    count: i,
    head: i > 0 ? records[i - 1].hash : GENESIS_HASH,
    reason,
    badIndex: i,
    ...(records[i] && typeof records[i].seq === 'number' ? { badSeq: records[i].seq } : {}),
  });
  let key: CryptoKey;
  let keyId: string;
  try {
    key = await crypto.subtle.importKey('raw', fromBase64(publicKey), { name: 'Ed25519' }, false, ['verify']);
    keyId = await keyIdFor(publicKey);
  } catch {
    return { ok: false, count: 0, head: GENESIS_HASH, reason: 'The public key could not be read.' };
  }
  let prev: Receipt | null = null;
  for (const [i, r] of records.entries()) {
    const keys = r && typeof r === 'object' ? Object.keys(r).sort().join() : '';
    if (keys !== [...RECEIPT_FIELDS].sort().join()) return fail('A record has missing or extra fields.', i);
    if (r.seq !== (prev ? prev.seq + 1 : firstSeq)) return fail('Records are out of order or missing.', i);
    if (r.prevHash !== (prev ? prev.hash : GENESIS_HASH)) return fail('A record does not link to the one before it.', i);
    if (r.keyId !== keyId) return fail('A record was signed by a different key.', i);
    if ('0x' + (await sha256Hex(canonicalJson(recordBody(r)))) !== r.hash) return fail('A record was changed after it was written.', i);
    if (typeof r.signature !== 'string' || !isCanonicalBase64(r.signature)) return fail('A signature is not written the one allowed way.', i);
    let good = false;
    try {
      good = await crypto.subtle.verify({ name: 'Ed25519' }, key, fromBase64(r.signature), utf8(r.hash));
    } catch {
      good = false;
    }
    if (!good) return fail('A signature does not match.', i);
    prev = r;
  }
  return { ok: true, count: records.length, head: prev ? prev.hash : GENESIS_HASH };
}

/** One record as one log line: fields in a fixed order, no spaces. */
export function serializeRecord(r: Receipt): string {
  return JSON.stringify(Object.fromEntries(RECEIPT_FIELDS.map((k) => [k, r[k]])));
}

/**
 * Checks a JSON-lines log. Every line must be exactly how serializeRecord writes it, so a change
 * to any byte either breaks the JSON, changes a checked value, or makes the line non-canonical.
 */
export async function verifyLog(text: string, publicKey: string, firstSeq = 1): Promise<VerifyResult & { records: Receipt[] }> {
  if (text === '') return { ok: true, count: 0, head: GENESIS_HASH, records: [] };
  if (!text.endsWith('\n')) return { ok: false, count: 0, head: GENESIS_HASH, reason: 'The log does not end with a newline.', records: [] };
  const lines = text.slice(0, -1).split('\n');
  const records: Receipt[] = [];
  for (const [i, line] of lines.entries()) {
    let r: Receipt;
    try {
      r = JSON.parse(line);
    } catch {
      return { ok: false, count: i, head: records.at(-1)?.hash ?? GENESIS_HASH, reason: 'A line is not valid JSON.', badIndex: i, records };
    }
    if (!r || typeof r !== 'object' || Array.isArray(r) || serializeRecord(r) !== line) {
      return { ok: false, count: i, head: records.at(-1)?.hash ?? GENESIS_HASH, reason: 'A line is not written the one allowed way.', badIndex: i, records };
    }
    records.push(r);
  }
  return { ...(await verifyRecords(records, publicKey, firstSeq)), records };
}
