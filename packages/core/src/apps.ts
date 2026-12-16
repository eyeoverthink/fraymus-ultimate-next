// Installing, starting, stopping, updating and rolling back apps. The core decides and signs; the
// installer does the Docker work. Every action leaves a receipt, whether it worked or not.
//
// What Fraymus Ultimate did in DockerService (install with dependencies first, one operation per
// app at a time, update to a chosen tag, roll back on failure) lives here and in the installer.
// Operations run as jobs: an install can take many minutes, longer than one HTTP request.

import type { InstallerHealth } from '../../installer/src/http.ts';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AppManifest, SignedPlan } from '../../contracts/src/types.ts';
import { evaluateManifest } from '../../installer/src/guard.ts';
import { signPlan } from '../../installer/src/plan.ts';
import type { PlanOutcome } from '../../installer/src/service.ts';
import { fillSecrets, secretRefs, secretScope, type Catalog } from './catalog.ts';
import type { AnchoredChain } from './anchor.ts';
import type { Db } from './db.ts';
import { HttpError } from './http.ts';
import { admit, isOwnRepo, manifestHash, verifyGatePass, type VerifiedStatus } from './verified.ts';

/** How the core reaches the installer. */
export interface InstallerLink {
  send(signed: SignedPlan): Promise<PlanOutcome>;
  /** Host path the apps' ${storage} stands for. */
  storageRoot: string;
  /** The app network made by the box's compose file. */
  network: string;
  /** The installer's own health, with the card GPU apps get on this machine (step 13). */
  health?: () => Promise<InstallerHealth>;
}

export type JobKind = 'install' | 'update' | 'rollback' | 'start' | 'stop' | 'uninstall' | 'install-stack';

export interface JobStep {
  appId: string;
  action: string;
  status: PlanOutcome['status'];
  image: string | null;
  rolledBack: boolean;
  reasons: string[];
  warnings: string[];
  output: string | null;
}

export interface Job {
  id: string;
  kind: JobKind;
  target: string;
  state: 'running' | 'done' | 'failed' | 'refused';
  steps: JobStep[];
  startedAt: string;
  finishedAt: string | null;
  by: string;
}

export interface InstallRow {
  app_id: string;
  manifest: string;
  previous_manifest: string | null;
  status: 'running' | 'stopped';
  installed_at: number;
  updated_at: number;
}

const TAG = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** Image without its tag or digest: ghcr.io/kiwix/kiwix-serve:3.8.1 → ghcr.io/kiwix/kiwix-serve. */
export function imageBase(image: string): string {
  const noDigest = image.split('@')[0];
  const slash = noDigest.lastIndexOf('/');
  const colon = noDigest.lastIndexOf(':');
  return colon > slash ? noDigest.slice(0, colon) : noDigest;
}

const tail = (s: string | undefined, n = 4000) => (s ? (s.length > n ? '…' + s.slice(-n) : s) : null);

export class AppOps {
  private readonly db: Db;
  private readonly chain: AnchoredChain;
  private readonly catalog: Catalog;
  private readonly link: InstallerLink | null;
  private readonly clock: () => number;
  private readonly reservedPorts: number[];
  private readonly verified: Map<string, VerifiedStatus>;
  private readonly owners: string[];
  private readonly gateKeys: string[];
  private readonly jobs = new Map<string, Job>();
  private readonly busy = new Set<string>();
  private readonly settled = new Map<string, Promise<void>>();
  /** Plans go to the installer one at a time, each signed just before it is sent. */
  private sendQueue: Promise<unknown> = Promise.resolve();

  constructor(opts: {
    db: Db; chain: AnchoredChain; catalog: Catalog; link: InstallerLink | null; clock: () => number; reservedPorts?: number[];
    verified?: Map<string, VerifiedStatus>; owners?: string[]; gateKeys?: string[];
  }) {
    this.verified = opts.verified ?? new Map();
    this.owners = opts.owners ?? [];
    this.gateKeys = opts.gateKeys ?? [];
    this.db = opts.db;
    this.chain = opts.chain;
    this.catalog = opts.catalog;
    this.link = opts.link;
    this.clock = opts.clock;
    this.reservedPorts = opts.reservedPorts ?? [8380];
  }

  // ── State ────────────────────────────────────────────────────────────────────────────────

  installed(appId: string): InstallRow | undefined {
    return this.db.prepare('SELECT * FROM app_installs WHERE app_id = ?').get(appId) as InstallRow | undefined;
  }

  listInstalled() {
    const rows = this.db.prepare('SELECT * FROM app_installs ORDER BY app_id').all() as unknown as InstallRow[];
    return rows.map((r) => {
      const m = JSON.parse(r.manifest) as AppManifest;
      const prev = r.previous_manifest ? (JSON.parse(r.previous_manifest) as AppManifest) : null;
      const inCatalog = this.catalog.byId.get(r.app_id);
      return {
        appId: r.app_id,
        name: m.name,
        stack: m.stack ?? null,
        image: m.image,
        status: r.status,
        previousImage: prev?.image ?? null,
        catalogImage: inCatalog?.image ?? null,
        updateAvailable: Boolean(inCatalog && JSON.stringify(inCatalog) !== JSON.stringify(m)),
        installedAt: new Date(r.installed_at).toISOString(),
        updatedAt: new Date(r.updated_at).toISOString(),
      };
    });
  }

  app(appId: string): AppManifest {
    const m = this.catalog.byId.get(appId);
    if (!m) throw new HttpError(404, 'No such app.');
    return m;
  }

  job(id: string) {
    return this.jobs.get(id);
  }
  /** Resolves when the job has ended (for tests and the live check). */
  async wait(id: string): Promise<Job> {
    await this.settled.get(id);
    return this.jobs.get(id)!;
  }
  recentJobs() {
    return [...this.jobs.values()].slice(-50).reverse();
  }

  // ── Secrets ──────────────────────────────────────────────────────────────────────────────

  private secretValues(scope: string): Map<string, string> {
    const rows = this.db.prepare('SELECT name, value FROM app_secrets WHERE scope = ?').all(scope) as { name: string; value: string }[];
    return new Map(rows.map((r) => [r.name, r.value]));
  }

  /** One app's secret, for the core's own use (the memory module's Hindsight key). Never sent over HTTP. */
  secretFor(appId: string, name: string): string | undefined {
    const m = this.catalog.byId.get(appId);
    return m ? this.secretValues(secretScope(m)).get(name) : undefined;
  }

  /** Every secret value the box holds, so the memory module can refuse to store any of them. */
  allSecretValues(): string[] {
    return (this.db.prepare('SELECT value FROM app_secrets').all() as { value: string }[]).map((r) => r.value);
  }

  /** Every secret the catalog declares, with whether it has a value. Never the values. */
  listSecrets() {
    const out = new Map<string, { scope: string; name: string; generate: boolean; optional: boolean; description: string | null; usedBy: string[]; set: boolean }>();
    for (const m of this.catalog.byId.values()) {
      for (const s of m.secrets ?? []) {
        const key = `${secretScope(m)}/${s.name}`;
        const e = out.get(key) ?? { scope: secretScope(m), name: s.name, generate: s.generate, optional: s.optional, description: s.description ?? null, usedBy: [], set: false };
        e.usedBy.push(m.id);
        out.set(key, e);
      }
    }
    for (const e of out.values()) e.set = this.secretValues(e.scope).has(e.name);
    return [...out.values()].sort((a, b) => (a.scope + a.name).localeCompare(b.scope + b.name));
  }

  async setSecret(scope: string, name: string, value: string, who: string) {
    if (!this.listSecrets().some((s) => s.scope === scope && s.name === name)) throw new HttpError(404, 'No app declares that secret.');
    this.db
      .prepare('INSERT INTO app_secrets (scope, name, value, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(scope, name) DO UPDATE SET value = excluded.value, created_at = excluded.created_at')
      .run(scope, name, value, this.clock());
    await this.chain.append({ type: 'ACCESS', what: `secret ${name} for ${scope} set`, who });
  }

  /** Owner secrets an app still needs before it can be installed. */
  missingSecrets(m: AppManifest): string[] {
    const have = this.secretValues(secretScope(m));
    return (m.secrets ?? []).filter((s) => !s.generate && !s.optional && !have.has(s.name) && secretRefs(m).includes(s.name)).map((s) => s.name);
  }

  /** The manifest with its secrets filled in; generated ones are made (and kept) the first time. */
  private filled(m: AppManifest): AppManifest {
    const scope = secretScope(m);
    const have = this.secretValues(scope);
    for (const s of m.secrets ?? []) {
      if (s.generate && !have.has(s.name)) {
        const v = randomBytes(48).toString('base64url');
        this.db.prepare('INSERT OR IGNORE INTO app_secrets (scope, name, value, created_at) VALUES (?, ?, ?, ?)').run(scope, s.name, v, this.clock());
        have.set(s.name, (this.db.prepare('SELECT value FROM app_secrets WHERE scope = ? AND name = ?').get(scope, s.name) as { value: string }).value);
      }
    }
    return fillSecrets(m, have);
  }

  // ── Verified apps (step 6) ───────────────────────────────────────────────────────────────

  /** An app from your own repos installs only as the exact manifest a trusted gate signed. */
  private assertVerified(m: AppManifest) {
    if (!isOwnRepo(m, this.owners)) return;
    const v = this.verified.get(m.id);
    if (!v?.verified || v.manifestHash !== manifestHash(m)) {
      throw new HttpError(409, `${m.id} is from your own repos and needs a signed PASS from the agent-exam-platform gate first. ${v?.verified ? 'This manifest is not the one the pass was signed for.' : v?.reason ?? 'No gate pass yet.'}`);
    }
  }

  listVerified() {
    return [...this.verified.values()].sort((a, b) => a.appId.localeCompare(b.appId));
  }

  /** Adds (or replaces) an app from your repos with its gate pass. Refused unless the pass checks out. */
  async addVerified(manifest: AppManifest, passText: string, who: string) {
    const r = await verifyGatePass(passText, manifest, this.gateKeys);
    if (r.ok && !isOwnRepo(manifest, this.owners)) {
      r.ok = false;
      r.reason = 'Only apps from your own repos go through the gate; this one is not.';
    }
    if (r.ok && this.catalog.stacks.some((s) => s.members.some((x) => x.id === manifest.id))) {
      r.ok = false;
      r.reason = 'A stack member cannot be replaced by a verified app.';
    }
    if (!r.ok) {
      await this.chain.append({ type: 'HELD', what: `verified app ${String((manifest as { id?: unknown })?.id).slice(0, 64)} refused: ${r.reason}`, who });
      throw new HttpError(422, r.reason);
    }
    this.db
      .prepare('INSERT INTO verified_apps (app_id, manifest, gate_pass, key_id, added_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(app_id) DO UPDATE SET manifest = excluded.manifest, gate_pass = excluded.gate_pass, key_id = excluded.key_id, added_at = excluded.added_at')
      .run(manifest.id, JSON.stringify(manifest), passText, r.keyId!, this.clock());
    admit(this.catalog, manifest);
    const status: VerifiedStatus = { appId: manifest.id, name: manifest.name, verified: true, reason: r.reason, image: manifest.image, keyId: r.keyId, manifestHash: r.manifestHash, verification: r.verification, source: 'added' };
    this.verified.set(manifest.id, status);
    await this.chain.append({ type: 'APPROVAL', what: `verified app ${manifest.id} (${manifest.image}) admitted with gate pass from key ${r.keyId}`, who });
    return status;
  }

  // ── Checks before anything runs ──────────────────────────────────────────────────────────

  /** Apps to install first (missing dependencies, deepest first), then the app itself. */
  installOrder(appId: string): AppManifest[] {
    const order: AppManifest[] = [];
    const seen = new Set<string>();
    const visit = (id: string) => {
      if (seen.has(id)) throw new HttpError(500, `The catalog has a dependency loop at ${id}.`);
      seen.add(id);
      const m = this.app(id);
      this.assertVerified(m);
      if (m.dependsOn && !this.installed(m.dependsOn)) visit(m.dependsOn);
      order.push(m);
    };
    visit(appId);
    return order;
  }

  /** Port of createContainerPreflight: what the guard says, which secrets are missing, what comes first. */
  preflight(appId: string) {
    if (this.installed(appId)) throw new HttpError(409, `${appId} is already installed.`);
    const order = this.installOrder(appId);
    return {
      appId,
      installsFirst: order.slice(0, -1).map((m) => m.id),
      apps: order.map((m) => {
        const g = evaluateManifest(m, { storageRoot: this.link?.storageRoot ?? '/opt/fraymus/storage', reservedPorts: this.reservedPorts });
        return { appId: m.id, image: m.image, blocked: g.blocked, warnings: g.warnings, missingSecrets: this.missingSecrets(m), gpu: m.gpu ?? null };
      }),
    };
  }

  // ── Jobs ─────────────────────────────────────────────────────────────────────────────────

  private needLink(): InstallerLink {
    if (!this.link) throw new HttpError(503, 'No installer is connected to this core (set FRAYMUS_INSTALLER_SOCKET).');
    return this.link;
  }

  private startJob(kind: JobKind, target: string, appIds: string[], who: string, work: (job: Job) => Promise<void>): Job {
    this.needLink();
    const clash = appIds.find((id) => this.busy.has(id));
    if (clash) throw new HttpError(409, `${clash} already has an operation in progress.`);
    for (const id of appIds) this.busy.add(id);
    const job: Job = { id: randomUUID(), kind, target, state: 'running', steps: [], startedAt: new Date(this.clock()).toISOString(), finishedAt: null, by: who };
    this.jobs.set(job.id, job);
    if (this.jobs.size > 200) {
      const oldest = this.jobs.keys().next().value!;
      this.jobs.delete(oldest);
      this.settled.delete(oldest);
    }
    const settled = work(job)
      .then(() => {
        job.state = job.steps.every((s) => s.status === 'done') ? 'done' : job.steps.some((s) => s.status === 'failed') ? 'failed' : 'refused';
      })
      .catch(async (e) => {
        console.error(e);
        job.state = 'failed';
        job.steps.push({ appId: target, action: kind, status: 'failed', image: null, rolledBack: false, reasons: ['The core could not reach the installer. The details are in its log.'], warnings: [], output: null });
        await this.chain.append({ type: kindReceipt(kind), what: `${kind} of ${target} failed: the core could not reach the installer`, who }).catch(() => undefined);
      })
      .finally(() => {
        job.finishedAt = new Date(this.clock()).toISOString();
        for (const id of appIds) this.busy.delete(id);
      });
    this.settled.set(job.id, settled);
    return job;
  }

  /** Signs one plan, sends it, records the receipt, and returns the outcome. */
  private async step(job: Job, action: SignedPlan['plan']['action'], app: AppManifest | null, appId: string, force: boolean, who: string): Promise<PlanOutcome> {
    const link = this.needLink();
    const run = this.sendQueue.then(async () => {
      const signed = await signPlan({ action, app: app ?? undefined, appId, storageRoot: link.storageRoot, network: link.network, force }, this.chain.signer, this.clock());
      return link.send(signed);
    });
    this.sendQueue = run.catch(() => undefined);
    const out = await run;
    job.steps.push({
      appId, action, status: out.status, image: out.image ?? null, rolledBack: out.rolledBack ?? false,
      reasons: out.reasons, warnings: out.warnings, output: tail(out.output),
    });
    const what =
      out.status === 'done'
        ? `${action} of ${appId}${out.image ? ` (${out.image})` : ''} done`
        : `${action} of ${appId} ${out.status}${out.rolledBack ? ', rolled back' : ''}: ${out.reasons.join(' ').slice(0, 400)}`;
    await this.chain.append({ type: kindReceipt(action), what, who });
    return out;
  }

  install(appId: string, force: boolean, who: string): Job {
    if (this.installed(appId)) throw new HttpError(409, `${appId} is already installed. Update it instead.`);
    const order = this.installOrder(appId);
    this.checkBeforeStart(order, force);
    return this.startJob('install', appId, order.map((m) => m.id), who, async (job) => {
      for (const m of order) {
        if (this.installed(m.id)) continue;
        const out = await this.step(job, 'install', this.filled(m), m.id, force, who);
        if (out.status !== 'done') return;
        const t = this.clock();
        this.db.prepare("INSERT INTO app_installs (app_id, manifest, previous_manifest, status, installed_at, updated_at) VALUES (?, ?, NULL, 'running', ?, ?)").run(m.id, JSON.stringify(m), t, t);
      }
    });
  }

  installStack(stackId: string, force: boolean, who: string): Job {
    const stack = this.catalog.stacks.find((s) => s.id === stackId);
    if (!stack) throw new HttpError(404, 'No such stack.');
    const order: AppManifest[] = [];
    for (const m of stack.members) for (const x of this.installOrder(m.id)) if (!order.some((o) => o.id === x.id) && !this.installed(x.id)) order.push(x);
    if (!order.length) throw new HttpError(409, `Every member of ${stackId} is already installed.`);
    this.checkBeforeStart(order, force);
    return this.startJob('install-stack', stackId, order.map((m) => m.id), who, async (job) => {
      for (const m of order) {
        const out = await this.step(job, 'install', this.filled(m), m.id, force, who);
        if (out.status !== 'done') return;
        const t = this.clock();
        this.db.prepare("INSERT INTO app_installs (app_id, manifest, previous_manifest, status, installed_at, updated_at) VALUES (?, ?, NULL, 'running', ?, ?)").run(m.id, JSON.stringify(m), t, t);
      }
    });
  }

  /**
   * Checks every app a job would touch before the first one runs, so a stack or a dependency
   * chain is not left half installed by a check that was bound to fail. The installer checks
   * again; it is the one that decides.
   */
  private checkBeforeStart(order: AppManifest[], force: boolean) {
    const missing = order.flatMap((m) => this.missingSecrets(m).map((n) => `${secretScope(m)}/${n}`));
    if (missing.length) throw new HttpError(409, `Set these secrets first: ${[...new Set(missing)].join(', ')}.`);
    const storageRoot = this.needLink().storageRoot;
    const blocked: string[] = [];
    const warnings: string[] = [];
    for (const m of order) {
      const g = evaluateManifest(fillSecrets(m, new Map((m.secrets ?? []).map((s) => [s.name, 'x']))), { storageRoot, reservedPorts: this.reservedPorts });
      blocked.push(...g.blocked.map((b) => `${m.id}: ${b}`));
      warnings.push(...g.warnings.map((w) => `${m.id}: ${w}`));
    }
    if (blocked.length) throw new HttpError(409, `Refused by the safety check: ${blocked.join(' ')}`);
    if (warnings.length && !force) throw new HttpError(409, `Accept these warnings by sending force: true. ${warnings.join(' ')}`);
  }

  private mustBeInstalled(appId: string): InstallRow {
    this.app(appId);
    const row = this.installed(appId);
    if (!row) throw new HttpError(409, `${appId} is not installed.`);
    return row;
  }

  /** Update to the catalog's version, or to another tag of the same image (port of updateContainer's target). */
  update(appId: string, opts: { tag?: string; force?: boolean }, who: string): Job {
    const row = this.mustBeInstalled(appId);
    const current = JSON.parse(row.manifest) as AppManifest;
    let target: AppManifest;
    if (opts.tag !== undefined) {
      if (isOwnRepo(current, this.owners)) throw new HttpError(409, `${appId} is from your own repos: it updates only to a manifest with a new gate pass, not to a tag.`);
      if (!TAG.test(opts.tag)) throw new HttpError(400, 'That is not a valid image tag.');
      target = { ...current, image: `${imageBase(current.image)}:${opts.tag}` };
    } else {
      target = this.app(appId);
    }
    if (JSON.stringify(target) === JSON.stringify(current)) throw new HttpError(409, `${appId} already runs ${current.image}.`);
    this.assertVerified(target);
    this.checkBeforeStart([target], opts.force ?? false);
    return this.startJob('update', appId, [appId], who, async (job) => {
      const out = await this.step(job, 'update', this.filled(target), appId, opts.force ?? false, who);
      if (out.status === 'done') {
        this.db.prepare("UPDATE app_installs SET manifest = ?, previous_manifest = ?, status = 'running', updated_at = ? WHERE app_id = ?").run(JSON.stringify(target), row.manifest, this.clock(), appId);
      }
    });
  }

  rollback(appId: string, who: string): Job {
    const row = this.mustBeInstalled(appId);
    if (!row.previous_manifest) throw new HttpError(409, `${appId} has no earlier version to roll back to.`);
    return this.startJob('rollback', appId, [appId], who, async (job) => {
      const out = await this.step(job, 'rollback', null, appId, false, who);
      if (out.status === 'done') {
        this.db.prepare("UPDATE app_installs SET manifest = previous_manifest, previous_manifest = manifest, status = 'running', updated_at = ? WHERE app_id = ?").run(this.clock(), appId);
      }
    });
  }

  simple(action: 'start' | 'stop' | 'uninstall', appId: string, who: string): Job {
    this.mustBeInstalled(appId);
    if (action === 'uninstall') {
      const users = (this.db.prepare('SELECT manifest FROM app_installs').all() as { manifest: string }[])
        .map((r) => JSON.parse(r.manifest) as AppManifest)
        .filter((m) => m.dependsOn === appId);
      if (users.length) throw new HttpError(409, `${users.map((m) => m.id).join(', ')} depends on ${appId}. Uninstall that first.`);
    }
    return this.startJob(action, appId, [appId], who, async (job) => {
      const out = await this.step(job, action, null, appId, false, who);
      if (out.status !== 'done') return;
      if (action === 'uninstall') this.db.prepare('DELETE FROM app_installs WHERE app_id = ?').run(appId);
      else this.db.prepare('UPDATE app_installs SET status = ?, updated_at = ? WHERE app_id = ?').run(action === 'start' ? 'running' : 'stopped', this.clock(), appId);
    });
  }
}

function kindReceipt(kind: string) {
  return kind === 'uninstall' ? 'UNINSTALL' : kind === 'update' || kind === 'rollback' ? 'UPDATE' : kind === 'start' ? 'START' : kind === 'stop' ? 'STOP' : 'INSTALL';
}
