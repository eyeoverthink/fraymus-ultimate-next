// Verified apps: an app built from your own repos joins the catalog only with a signed PASS from
// the agent-exam-platform gate (src/fraymus/gate.py, scope "publish"), signed for this exact
// manifest. The manifest must pin its image by digest, so the PASS covers the exact image too.
//
// A gate pass is the canonical JSON report the gate writes:
//   {"payload":{"artifact_hash":…,"kind":"gate-pass","scope":"publish","verification":{…}},
//    "signature":{"alg":"Ed25519","key_id":"<16 hex>","sig":"<base64>"}}
// The signature covers the payload's bytes exactly as written, so they are checked as written,
// never re-serialised. key_id is the first 16 hex of SHA-256 of the raw public key (signing.py).

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Catalog } from './catalog.ts';
import type { Db } from './db.ts';
import type { AppManifest } from '../../contracts/src/types.ts';
import { validate } from '../../contracts/src/validate.ts';
import { canonicalJson, fromBase64, isCanonicalBase64 } from '../../receipts/src/index.ts';

export interface GatePassResult {
  ok: boolean;
  reason: string;
  keyId: string | null;
  manifestHash: string;
  verification: Record<string, unknown> | null;
}

/** sha256 of the manifest's canonical JSON: what the gate is asked to sign as artifact_hash. */
export function manifestHash(m: AppManifest): string {
  return createHash('sha256').update(canonicalJson(m)).digest('hex');
}

/** The gate's key_id for a raw Ed25519 public key (base64). */
export function gateKeyId(publicKey: string): string {
  return createHash('sha256').update(fromBase64(publicKey)).digest('hex').slice(0, 16);
}

/** An app is from your own repos when its image or source repo is under one of these owners. */
export function isOwnRepo(m: AppManifest, owners: string[]): boolean {
  const image = m.image.toLowerCase();
  return owners.some((o) => {
    const owner = o.toLowerCase();
    return (
      image.startsWith(`ghcr.io/${owner}/`) ||
      image.startsWith(`docker.io/${owner}/`) ||
      image.startsWith(`${owner}/`) ||
      (m.sourceRepo ?? '').toLowerCase().startsWith(`https://github.com/${owner}/`)
    );
  });
}

const SIGNATURE_TAIL = /,"signature":\{"alg":"Ed25519","key_id":"([0-9a-f]{16})","sig":"([A-Za-z0-9+/]+={0,2})"\}\}$/;
const bare = (h: unknown) => (typeof h === 'string' ? h.trim().toLowerCase().replace(/^sha256:/, '') : '');

/** Checks a gate pass for one manifest against the gate keys this box trusts. */
export async function verifyGatePass(text: string, manifest: AppManifest, trustedKeys: string[]): Promise<GatePassResult> {
  const hash = manifestHash(manifest);
  const fail = (reason: string, keyId: string | null = null): GatePassResult => ({ ok: false, reason, keyId, manifestHash: hash, verification: null });

  const shape = validate('app', manifest);
  if (!shape.ok) return fail(`The manifest is malformed: ${shape.errors.join('; ')}`);
  if (!/@sha256:[a-f0-9]{64}$/.test(manifest.image)) return fail('A verified app must pin its image by digest (image@sha256:…).');

  if (typeof text !== 'string' || !text.startsWith('{"payload":')) return fail('Not a gate report.');
  const tail = SIGNATURE_TAIL.exec(text);
  if (!tail) return fail('The report does not end in an Ed25519 signature written the one allowed way.');
  const [, keyId, sig] = tail;
  if (!isCanonicalBase64(sig)) return fail('The signature is not written the one allowed way.', keyId);
  const payloadText = text.slice('{"payload":'.length, tail.index);

  const key = trustedKeys.find((k) => gateKeyId(k) === keyId);
  if (!key) return fail(trustedKeys.length ? 'The pass was signed by a gate key this box does not trust.' : 'No gate key is set on this box (FRAYMUS_GATE_PUBLIC_KEY).', keyId);
  let good = false;
  try {
    const pub = await crypto.subtle.importKey('raw', fromBase64(key), { name: 'Ed25519' }, false, ['verify']);
    good = await crypto.subtle.verify({ name: 'Ed25519' }, pub, fromBase64(sig), new TextEncoder().encode(payloadText));
  } catch {
    good = false;
  }
  if (!good) return fail('The signature does not match the report.', keyId);

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(payloadText);
  } catch {
    return fail('The signed payload is not JSON.', keyId);
  }
  if (payload.kind !== 'gate-pass') return fail('The signed report is not a gate pass.', keyId);
  if (payload.scope !== 'publish') return fail(`The gate pass is for scope "${String(payload.scope)}", not "publish".`, keyId);
  if (bare(payload.artifact_hash) !== hash) return fail('The gate pass was signed for a different manifest (or a different image digest).', keyId);
  const verification = payload.verification as Record<string, unknown> | undefined;
  if (!verification || verification.pass !== true) return fail('The gate pass does not record a passing verification.', keyId);
  return { ok: true, reason: 'Signed PASS from a trusted gate key for this exact manifest.', keyId, manifestHash: hash, verification };
}

// ── Joining the catalog ─────────────────────────────────────────────────────────────────────

export interface VerifiedStatus {
  appId: string;
  name: string;
  verified: boolean;
  reason: string;
  image: string;
  keyId: string | null;
  manifestHash: string | null;
  verification: Record<string, unknown> | null;
  source: 'catalog' | 'added' | null;
}

export interface VerifiedOptions {
  /** catalog/verified: one folder per app with manifest.json and gate-pass.json. */
  dir: string;
  /** Raw Ed25519 public keys (base64) of the gates this box trusts. */
  gateKeys: string[];
  /** GitHub owners whose apps need a PASS. */
  owners: string[];
}


/** Puts a verified manifest in the catalog, in place of an unverified one with the same id. */
export function admit(catalog: Catalog, m: AppManifest) {
  const i = catalog.apps.findIndex((a) => a.id === m.id);
  if (i >= 0) catalog.apps[i] = m;
  else catalog.apps.push(m);
  catalog.byId.set(m.id, m);
}

/**
 * Loads catalog/verified and the apps the owner added, checks each gate pass, and records for
 * every app from your repos whether it may be installed. Only a verified manifest replaces the
 * catalog's own copy; an unverified one stays listed but can't be installed.
 */
export async function applyVerified(catalog: Catalog, db: Db, opts: VerifiedOptions): Promise<Map<string, VerifiedStatus>> {
  const status = new Map<string, VerifiedStatus>();
  const consider = async (m: AppManifest, passText: string | null, source: 'catalog' | 'added', folder?: string) => {
    let r: GatePassResult;
    if (folder !== undefined && folder !== m.id) r = { ok: false, reason: `The folder ${folder} holds a manifest for ${m.id}.`, keyId: null, manifestHash: manifestHash(m), verification: null };
    else if (catalog.stacks.some((s) => s.members.some((x) => x.id === m.id))) r = { ok: false, reason: 'A stack member cannot be replaced by a verified app.', keyId: null, manifestHash: manifestHash(m), verification: null };
    else if (passText === null) r = { ok: false, reason: 'No gate pass yet.', keyId: null, manifestHash: manifestHash(m), verification: null };
    else r = await verifyGatePass(passText, m, opts.gateKeys);
    if (r.ok) admit(catalog, m);
    if (r.ok || !status.get(m.id)?.verified) {
      status.set(m.id, { appId: m.id, name: m.name, verified: r.ok, reason: r.reason, image: m.image, keyId: r.keyId, manifestHash: r.manifestHash, verification: r.verification, source });
    }
  };
  if (existsSync(opts.dir)) {
    for (const folder of readdirSync(opts.dir).sort()) {
      const mf = join(opts.dir, folder, 'manifest.json');
      if (!existsSync(mf)) continue;
      const pf = join(opts.dir, folder, 'gate-pass.json');
      await consider(JSON.parse(readFileSync(mf, 'utf8')), existsSync(pf) ? readFileSync(pf, 'utf8').replace(/\n$/, '') : null, 'catalog', folder);
    }
  }
  for (const row of db.prepare('SELECT manifest, gate_pass FROM verified_apps ORDER BY added_at').all() as { manifest: string; gate_pass: string }[]) {
    await consider(JSON.parse(row.manifest), row.gate_pass, 'added');
  }
  for (const m of catalog.byId.values()) {
    if (isOwnRepo(m, opts.owners) && !status.has(m.id)) {
      status.set(m.id, { appId: m.id, name: m.name, verified: false, reason: 'From your own repos, with no gate pass yet.', image: m.image, keyId: null, manifestHash: null, verification: null, source: null });
    }
  }
  return status;
}
