// The installer: the only part of the box that holds the Docker socket. It carries out signed
// plans from the core and nothing else.
//
// Update and rollback port the safety net of Fraymus Ultimate's DockerService.updateContainer
// (admin/app/services/docker_service.ts, Project NOMAD, Apache-2.0): pull the new image before
// touching the running app, keep the old setup as the way back, check the new container stays up
// (or passes its health check, as _awaitContainerReady did), and put the old one back if it
// doesn't. Here the way back is the previous compose file instead of a container renamed to
// <name>_old, so it also survives a restart of the installer, and a manual rollback can use it
// later. Data is in bind mounts and is never touched.

import { mkdirSync, writeFileSync, existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { AppManifest, InstallPlan } from '../../contracts/src/types.ts';
import { verifyPlan, ReplayGuard } from './plan.ts';
import { evaluateManifest } from './guard.ts';
import { manifestToCompose, networkFor, projectName } from './compose.ts';
import { composeArgs, type ComposeRunner } from './runner.ts';
import type { ComposeMachine } from '../../machine/src/profile.ts';

export interface InstallerOptions {
  /** Raw Ed25519 public key (base64) of the core: the only signer the installer obeys. */
  trustedPublicKey: string;
  /** Where compose files are kept, one folder per app. */
  stateDir: string;
  runner: ComposeRunner;
  /** Host ports the box itself uses. */
  reservedPorts?: number[];
  /** This machine, from its profile and detection: which card GPU apps get, and Ollama's settings. */
  machine?: ComposeMachine;
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** How long a container without a health check must stay running to count as up (original: 5 s). */
  settleMs?: number;
  /** How long to wait for a health check to pass, on top of the app's own start period. */
  readyTimeoutMs?: number;
  pollMs?: number;
}

export interface PlanOutcome {
  ok: boolean;
  status: 'done' | 'refused' | 'failed';
  planId?: string;
  action?: InstallPlan['action'];
  appId?: string;
  reasons: string[];
  warnings: string[];
  /** The image the app runs after this plan, when the installer knows it. */
  image?: string;
  /** An update or rollback failed and the version before it was put back. */
  rolledBack?: boolean;
  output?: string;
}

interface PsRow {
  Service?: string;
  State?: string;
  Health?: string;
}

/** `docker compose ps --format json` prints one object per line (newer) or one array (older). */
export function parsePs(stdout: string): PsRow[] {
  const text = stdout.trim();
  if (!text) return [];
  if (text.startsWith('[')) return JSON.parse(text) as PsRow[];
  return text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as PsRow);
}

type Ready = { ready: true } | { ready: false; reason: string };

export class Installer {
  private readonly opts: InstallerOptions;
  private readonly replay = new ReplayGuard();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(opts: InstallerOptions) {
    this.opts = opts;
    mkdirSync(join(opts.stateDir, 'apps'), { recursive: true, mode: 0o700 });
  }

  private dir(appId: string) {
    return join(this.opts.stateDir, 'apps', appId);
  }
  composeFile(appId: string) {
    return join(this.dir(appId), 'compose.json');
  }
  previousFile(appId: string) {
    return join(this.dir(appId), 'compose.previous.json');
  }
  isInstalled(appId: string) {
    return existsSync(this.composeFile(appId));
  }

  /** Plans run one at a time, in the order they arrive. */
  execute(signed: unknown): Promise<PlanOutcome> {
    const run = this.queue.then(() => this.executeNow(signed));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private now() {
    return (this.opts.clock ?? Date.now)();
  }
  private sleep(ms: number) {
    return (this.opts.sleep ?? ((t: number) => new Promise<void>((r) => setTimeout(r, t))))(ms);
  }
  private write(file: string, text: string) {
    writeFileSync(file, text, { mode: 0o600 });
  }
  private imageIn(text: string, appId: string): string | undefined {
    try {
      return (JSON.parse(text).services?.[appId]?.image as string | undefined)?.replace(/\$\$/g, '$');
    } catch {
      return undefined;
    }
  }

  private async executeNow(signed: unknown): Promise<PlanOutcome> {
    const now = this.now();
    const check = await verifyPlan(signed, this.opts.trustedPublicKey, now);
    if (!check.ok) return { ok: false, status: 'refused', reasons: [check.reason], warnings: [] };
    const plan = check.plan;
    const base = { planId: plan.id, action: plan.action, appId: plan.appId };
    const refuse = (reasons: string[], warnings: string[] = []): PlanOutcome => ({ ...base, ok: false, status: 'refused', reasons, warnings });

    const installed = this.isInstalled(plan.appId);
    let warnings: string[] = [];
    if (plan.action === 'install' || plan.action === 'update') {
      if (plan.action === 'install' && installed) return refuse([`${plan.appId} is already installed. Update it instead.`]);
      if (plan.action === 'update' && !installed) return refuse([`${plan.appId} is not installed.`]);
      const g = evaluateManifest(plan.app as AppManifest, { storageRoot: plan.storageRoot, reservedPorts: this.opts.reservedPorts });
      warnings = g.warnings;
      const app = plan.app as AppManifest;
      if (app.gpu === 'nvidia' && this.opts.machine && this.opts.machine.accel !== 'nvidia') {
        g.blocked.push(`${plan.appId} needs an NVIDIA card with the NVIDIA Container Toolkit; this machine's profile found ${this.opts.machine.accel === 'amd' ? 'an AMD card' : 'no usable NVIDIA card'}.`);
      }
      if (g.blocked.length) return refuse(g.blocked, warnings);
      if (g.warnings.length && !plan.force) return refuse(['The plan has warnings the owner has not accepted.'], warnings);
    } else if (!installed) {
      return refuse([`${plan.appId} is not installed.`]);
    } else if (plan.action === 'rollback' && !existsSync(this.previousFile(plan.appId))) {
      return refuse([`${plan.appId} has no earlier version to roll back to.`]);
    }

    // Claimed last, so a refused plan can be fixed and signed again, but a carried-out one never repeats.
    if (!this.replay.claim(plan.id, Date.parse(plan.expiresAt), now)) return refuse(['This plan was already used.'], warnings);

    switch (plan.action) {
      case 'install':
        return this.install(plan, warnings);
      case 'update':
        return this.update(plan, warnings);
      case 'rollback':
        return this.rollback(plan);
      default:
        return this.simple(plan);
    }
  }

  private async ensureNetwork(m: AppManifest, appNetwork: string): Promise<string | null> {
    if (!m.stack) return null; // the app network belongs to the box's own compose file
    const name = networkFor(m, appNetwork);
    if ((await this.opts.runner.run(composeArgs.networkInspect(name))).code === 0) return null;
    const made = await this.opts.runner.run(composeArgs.networkCreate(name));
    return made.code === 0 ? null : `Could not make the stack network ${name}: ${made.stderr.trim()}`;
  }

  /** Port of _awaitContainerReady: running for settleMs, or healthy within the time allowed. */
  async waitReady(appId: string, startPeriodSec = 0): Promise<Ready> {
    const { runner } = this.opts;
    const project = projectName(appId);
    const file = this.composeFile(appId);
    const settle = this.opts.settleMs ?? 5000;
    const poll = this.opts.pollMs ?? 2000;
    const deadline = this.now() + startPeriodSec * 1000 + (this.opts.readyTimeoutMs ?? 120_000);
    const look = async (): Promise<PsRow | Ready> => {
      const r = await runner.run(composeArgs.ps(project, file));
      if (r.code !== 0) return { ready: false, reason: 'docker compose ps failed' };
      const row = parsePs(r.stdout).find((x) => x.Service === appId);
      if (!row) return { ready: false, reason: 'no container was made' };
      if (row.State !== 'running') return { ready: false, reason: `the container is ${row.State ?? 'not running'}` };
      return row;
    };
    let row = await look();
    if ('ready' in row) return row;
    if (!row.Health) {
      await this.sleep(settle);
      row = await look();
      return 'ready' in row ? row : { ready: true };
    }
    for (;;) {
      if (row.Health === 'healthy') return { ready: true };
      if (row.Health === 'unhealthy') return { ready: false, reason: 'it failed its health check' };
      // Still starting when time is up: accept it if it is running rather than roll back a slow boot.
      if (this.now() >= deadline) return { ready: true };
      await this.sleep(poll);
      row = await look();
      if ('ready' in row) return row;
    }
  }

  /** up -d, then wait for the app to be up. */
  private async upAndCheck(appId: string, startPeriodSec: number): Promise<{ ok: boolean; reason?: string; output: string }> {
    const up = await this.opts.runner.run(composeArgs.up(projectName(appId), this.composeFile(appId)));
    if (up.code !== 0) return { ok: false, reason: 'docker compose up failed', output: up.stderr || up.stdout };
    const ready = await this.waitReady(appId, startPeriodSec);
    if (ready.ready) return { ok: true, output: up.stderr || up.stdout };
    const logs = await this.opts.runner.run(composeArgs.logs(projectName(appId), this.composeFile(appId)));
    return { ok: false, reason: ready.reason, output: [up.stderr || up.stdout, logs.stdout].filter(Boolean).join('\n') };
  }

  private startPeriod(text: string, appId: string): number {
    try {
      const sp = JSON.parse(text).services?.[appId]?.healthcheck?.start_period as string | undefined;
      return sp ? Number.parseInt(sp, 10) || 0 : 0;
    } catch {
      return 0;
    }
  }

  private async install(plan: InstallPlan, warnings: string[]): Promise<PlanOutcome> {
    const app = plan.app as AppManifest;
    const base = { planId: plan.id, action: plan.action, appId: plan.appId, warnings };
    const failed = (reasons: string[], output?: string): PlanOutcome => ({ ...base, ok: false, status: 'failed', reasons, output });
    const net = await this.ensureNetwork(app, plan.network);
    if (net) return failed([net]);
    mkdirSync(this.dir(app.id), { recursive: true, mode: 0o700 });
    const file = this.composeFile(app.id);
    const text = JSON.stringify(manifestToCompose(app, { storageRoot: plan.storageRoot, network: plan.network, planId: plan.id, machine: this.opts.machine }), null, 2) + '\n';
    this.write(file, text);
    const cfg = await this.opts.runner.run(composeArgs.config(projectName(app.id), file));
    if (cfg.code !== 0) {
      renameSync(file, file + '.rejected');
      return failed(['docker compose did not accept the app.'], cfg.stderr);
    }
    const run = await this.upAndCheck(app.id, app.healthcheck?.startPeriodSec ?? 0);
    if (run.ok) return { ...base, ok: true, status: 'done', reasons: [], image: this.imageIn(text, app.id) ?? app.image, output: run.output };
    // Port of _cleanupFailedInstallation: take the half-made app away so it can be tried again. Its data stays.
    await this.opts.runner.run(composeArgs.down(projectName(app.id), file));
    renameSync(file, join(this.dir(app.id), 'compose.failed.json'));
    return failed([`${app.name} did not come up: ${run.reason}. It was removed again; its data folder is kept.`], run.output);
  }

  private async update(plan: InstallPlan, warnings: string[]): Promise<PlanOutcome> {
    const app = plan.app as AppManifest;
    const base = { planId: plan.id, action: plan.action, appId: plan.appId, warnings };
    const { runner } = this.opts;
    const project = projectName(app.id);
    const file = this.composeFile(app.id);
    const prevFile = this.previousFile(app.id);
    const current = readFileSync(file, 'utf8');
    const oldImage = this.imageIn(current, app.id);
    const keepPrev = existsSync(prevFile) ? readFileSync(prevFile, 'utf8') : null;
    const nothingChanged = (reasons: string[], output?: string): PlanOutcome => {
      this.write(file, current);
      return { ...base, ok: false, status: 'failed', reasons: [...reasons, 'Nothing was changed; the app still runs as before.'], image: oldImage, output };
    };

    const net = await this.ensureNetwork(app, plan.network);
    if (net) return nothingChanged([net]);
    const next = JSON.stringify(manifestToCompose(app, { storageRoot: plan.storageRoot, network: plan.network, planId: plan.id, machine: this.opts.machine }), null, 2) + '\n';
    this.write(file, next);
    const cfg = await runner.run(composeArgs.config(project, file));
    if (cfg.code !== 0) return nothingChanged(['docker compose did not accept the update.'], cfg.stderr);
    // Step 1 of the original: pull first, while the old version keeps running.
    const pull = await runner.run(composeArgs.pull(project, file));
    if (pull.code !== 0) return nothingChanged([`Could not pull ${this.imageIn(next, app.id) ?? app.image}.`], pull.stderr);

    this.write(prevFile, current);
    const run = await this.upAndCheck(app.id, app.healthcheck?.startPeriodSec ?? 0);
    if (run.ok) return { ...base, ok: true, status: 'done', reasons: [], image: this.imageIn(next, app.id) ?? app.image, output: run.output };

    // The original's rollbackToOld: put the previous version back and start it.
    this.write(file, current);
    if (keepPrev === null) rmSync(prevFile, { force: true });
    else this.write(prevFile, keepPrev);
    const back = await this.upAndCheck(app.id, this.startPeriod(current, app.id));
    return {
      ...base,
      ok: false,
      status: 'failed',
      rolledBack: true,
      image: oldImage,
      reasons: [
        `The updated app did not come up: ${run.reason}.`,
        back.ok ? `Rolled back to ${oldImage ?? 'the previous version'}, which is running.` : `Rolled back to ${oldImage ?? 'the previous version'}, but it did not come up either: ${back.reason}.`,
      ],
      output: [run.output, back.output].filter(Boolean).join('\n'),
    };
  }

  private async rollback(plan: InstallPlan): Promise<PlanOutcome> {
    const base = { planId: plan.id, action: plan.action, appId: plan.appId, warnings: [] as string[] };
    const file = this.composeFile(plan.appId);
    const prevFile = this.previousFile(plan.appId);
    const current = readFileSync(file, 'utf8');
    const previous = readFileSync(prevFile, 'utf8');
    const target = this.imageIn(previous, plan.appId);
    const from = this.imageIn(current, plan.appId);
    this.write(file, previous);
    const cfg = await this.opts.runner.run(composeArgs.config(projectName(plan.appId), file));
    if (cfg.code !== 0) {
      this.write(file, current);
      return { ...base, ok: false, status: 'failed', reasons: ['docker compose did not accept the earlier version.', 'Nothing was changed.'], image: from, output: cfg.stderr };
    }
    const run = await this.upAndCheck(plan.appId, this.startPeriod(previous, plan.appId));
    if (run.ok) {
      this.write(prevFile, current); // a second rollback goes forward again
      return { ...base, ok: true, status: 'done', reasons: [], image: target, output: run.output };
    }
    this.write(file, current);
    const back = await this.upAndCheck(plan.appId, this.startPeriod(current, plan.appId));
    return {
      ...base,
      ok: false,
      status: 'failed',
      rolledBack: true,
      image: from,
      reasons: [
        `The earlier version (${target}) did not come up: ${run.reason}.`,
        back.ok ? `Went back to ${from}, which is running.` : `Went back to ${from}, but it did not come up either: ${back.reason}.`,
      ],
      output: [run.output, back.output].filter(Boolean).join('\n'),
    };
  }

  private async simple(plan: InstallPlan): Promise<PlanOutcome> {
    const base = { planId: plan.id, action: plan.action, appId: plan.appId, warnings: [] as string[] };
    const file = this.composeFile(plan.appId);
    const project = projectName(plan.appId);
    const text = readFileSync(file, 'utf8');
    const image = this.imageIn(text, plan.appId);
    const args = plan.action === 'start' ? composeArgs.start(project, file) : plan.action === 'stop' ? composeArgs.stop(project, file) : composeArgs.down(project, file);
    const r = await this.opts.runner.run(args);
    if (r.code !== 0) return { ...base, ok: false, status: 'failed', reasons: [`docker compose ${plan.action} failed.`], image, output: r.stderr || r.stdout };
    if (plan.action === 'start') {
      const ready = await this.waitReady(plan.appId, this.startPeriod(text, plan.appId));
      if (!ready.ready) return { ...base, ok: false, status: 'failed', reasons: [`It started but did not stay up: ${ready.reason}.`], image };
    }
    if (plan.action === 'uninstall') {
      // The app's data stays on disk. Its compose file is kept aside for reference.
      renameSync(file, join(this.dir(plan.appId), 'compose.uninstalled.json'));
      rmSync(this.previousFile(plan.appId), { force: true });
    }
    return { ...base, ok: true, status: 'done', reasons: [], image: plan.action === 'uninstall' ? undefined : image, output: r.stderr || r.stdout };
  }
}
