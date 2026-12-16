// Signed install plans. The core signs a plan with its key; the installer trusts that one public
// key and checks the signature, the time window and that the plan has not been used before.

import { randomUUID } from 'node:crypto';
import type { AppManifest, InstallPlan, SignedPlan } from '../../contracts/src/types.ts';
import { validate } from '../../contracts/src/validate.ts';
import { canonicalJson, fromBase64, isCanonicalBase64, keyIdFor, type Signer } from '../../receipts/src/index.ts';

/** A plan must be used within this long of being signed. */
export const MAX_PLAN_LIFETIME_MS = 5 * 60_000;
/** Allowed difference between the two clocks. */
export const CLOCK_SKEW_MS = 30_000;

export interface PlanRequest {
  action: InstallPlan['action'];
  /** Needed for install and update; for the other actions only its id is used, or give appId. */
  app?: AppManifest;
  appId?: string;
  storageRoot: string;
  network: string;
  force?: boolean;
}

const CARRIES_APP = new Set<InstallPlan['action']>(['install', 'update']);

export async function signPlan(req: PlanRequest, signer: Signer, now = Date.now(), lifetimeMs = MAX_PLAN_LIFETIME_MS): Promise<SignedPlan> {
  const appId = req.app?.id ?? req.appId;
  if (!appId) throw new Error('A plan needs the app or its id.');
  if (CARRIES_APP.has(req.action) && !req.app) throw new Error(`A ${req.action} plan needs the app manifest.`);
  const plan: InstallPlan = {
    schema: 'fraymus-install-plan/1',
    id: randomUUID(),
    action: req.action,
    appId,
    app: CARRIES_APP.has(req.action) ? req.app! : null,
    storageRoot: req.storageRoot,
    network: req.network,
    force: req.force ?? false,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + lifetimeMs).toISOString(),
  };
  return { plan, keyId: signer.keyId, signature: await signer.sign(canonicalJson(plan)) };
}

/** Plan ids already carried out, kept until they expire so a plan can't be played twice. */
export class ReplayGuard {
  private seen = new Map<string, number>();
  /** True the first time an id is seen; false after. */
  claim(id: string, expiresAt: number, now: number): boolean {
    for (const [k, exp] of this.seen) if (exp < now - CLOCK_SKEW_MS) this.seen.delete(k);
    if (this.seen.has(id)) return false;
    this.seen.set(id, expiresAt);
    return true;
  }
}

export type PlanCheck = { ok: true; plan: InstallPlan } | { ok: false; reason: string };

/** Checks shape, key, signature and time window. Does not claim the id: the caller does, last. */
export async function verifyPlan(input: unknown, trustedPublicKey: string, now: number): Promise<PlanCheck> {
  const env = input as SignedPlan;
  if (!env || typeof env !== 'object' || Array.isArray(env)) return { ok: false, reason: 'Not a signed plan.' };
  const keys = Object.keys(env).sort().join();
  if (keys !== 'keyId,plan,signature') return { ok: false, reason: 'A signed plan has exactly plan, keyId and signature.' };
  if (env.keyId !== (await keyIdFor(trustedPublicKey))) return { ok: false, reason: 'The plan was signed by a key this installer does not trust.' };
  if (typeof env.signature !== 'string' || !isCanonicalBase64(env.signature)) return { ok: false, reason: 'The signature is not written the one allowed way.' };
  const shape = validate('plan', env.plan);
  if (!shape.ok) return { ok: false, reason: `The plan is malformed: ${shape.errors.join('; ')}` };
  let good = false;
  try {
    const key = await crypto.subtle.importKey('raw', fromBase64(trustedPublicKey), { name: 'Ed25519' }, false, ['verify']);
    good = await crypto.subtle.verify({ name: 'Ed25519' }, key, fromBase64(env.signature), new TextEncoder().encode(canonicalJson(env.plan)));
  } catch {
    good = false;
  }
  if (!good) return { ok: false, reason: 'The signature does not match the plan.' };
  const issued = Date.parse(env.plan.issuedAt);
  const expires = Date.parse(env.plan.expiresAt);
  if (issued > now + CLOCK_SKEW_MS) return { ok: false, reason: 'The plan is dated in the future.' };
  if (expires <= now) return { ok: false, reason: 'The plan has expired.' };
  if (expires - issued > MAX_PLAN_LIFETIME_MS) return { ok: false, reason: 'The plan is valid for longer than allowed.' };
  if (env.plan.app) {
    const app = validate('app', env.plan.app);
    if (!app.ok) return { ok: false, reason: `The app manifest is malformed: ${app.errors.join('; ')}` };
    if (env.plan.app.id !== env.plan.appId) return { ok: false, reason: 'The plan names a different app than its manifest.' };
  }
  return { ok: true, plan: env.plan };
}
