// The installer: the only part of the box that holds the Docker socket. It carries out signed
// plans from the core and nothing else.

import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppManifest, InstallPlan } from '../../contracts/src/types.ts';
import { verifyPlan, ReplayGuard } from './plan.ts';
import { evaluateManifest } from './guard.ts';
import { manifestToCompose, projectName } from './compose.ts';
import { composeArgs, type ComposeRunner } from './runner.ts';

export interface InstallerOptions {
  /** Raw Ed25519 public key (base64) of the core: the only signer the installer obeys. */
  trustedPublicKey: string;
  /** Where compose files are kept, one folder per app. */
  stateDir: string;
  runner: ComposeRunner;
  /** Host ports the box itself uses. */
  reservedPorts?: number[];
  clock?: () => number;
}

export interface PlanOutcome {
  ok: boolean;
  status: 'done' | 'refused' | 'failed';
  planId?: string;
  action?: InstallPlan['action'];
  appId?: string;
  reasons: string[];
  warnings: string[];
  output?: string;
}

export class Installer {
  private readonly opts: InstallerOptions;
  private readonly replay = new ReplayGuard();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(opts: InstallerOptions) {
    this.opts = opts;
    mkdirSync(join(opts.stateDir, 'apps'), { recursive: true, mode: 0o700 });
  }

  composeFile(appId: string) {
    return join(this.opts.stateDir, 'apps', appId, 'compose.json');
  }

  /** Plans run one at a time, in the order they arrive. */
  execute(signed: unknown): Promise<PlanOutcome> {
    const run = this.queue.then(() => this.executeNow(signed));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async executeNow(signed: unknown): Promise<PlanOutcome> {
    const now = (this.opts.clock ?? Date.now)();
    const check = await verifyPlan(signed, this.opts.trustedPublicKey, now);
    if (!check.ok) return { ok: false, status: 'refused', reasons: [check.reason], warnings: [] };
    const plan = check.plan;
    const base = { planId: plan.id, action: plan.action, appId: plan.appId };

    let warnings: string[] = [];
    if (plan.action === 'install') {
      const g = evaluateManifest(plan.app as AppManifest, { storageRoot: plan.storageRoot, reservedPorts: this.opts.reservedPorts });
      warnings = g.warnings;
      if (g.blocked.length) return { ...base, ok: false, status: 'refused', reasons: g.blocked, warnings };
      if (g.warnings.length && !plan.force) {
        return { ...base, ok: false, status: 'refused', reasons: ['The plan has warnings the owner has not accepted.'], warnings };
      }
    } else if (!existsSync(this.composeFile(plan.appId))) {
      return { ...base, ok: false, status: 'refused', reasons: [`${plan.appId} is not installed.`], warnings: [] };
    }

    // Claimed last, so a refused plan can be fixed and signed again, but a carried-out one never repeats.
    if (!this.replay.claim(plan.id, Date.parse(plan.expiresAt), now)) {
      return { ...base, ok: false, status: 'refused', reasons: ['This plan was already used.'], warnings };
    }

    const file = this.composeFile(plan.appId);
    const project = projectName(plan.appId);
    const { runner } = this.opts;
    if (plan.action === 'install') {
      mkdirSync(join(this.opts.stateDir, 'apps', plan.appId), { recursive: true, mode: 0o700 });
      const compose = manifestToCompose(plan.app as AppManifest, { storageRoot: plan.storageRoot, network: plan.network, planId: plan.id });
      const previous = existsSync(file) ? readFileSync(file, 'utf8') : null;
      writeFileSync(file, JSON.stringify(compose, null, 2) + '\n', { mode: 0o600 });
      const cfg = await runner.run(composeArgs.config(project, file));
      if (cfg.code !== 0) {
        if (previous === null) writeFileSync(file + '.rejected', JSON.stringify(compose, null, 2) + '\n', { mode: 0o600 });
        if (previous !== null) writeFileSync(file, previous, { mode: 0o600 });
        return { ...base, ok: false, status: 'failed', reasons: ['docker compose did not accept the app.'], warnings, output: cfg.stderr };
      }
      const up = await runner.run(composeArgs.up(project, file));
      return { ...base, ok: up.code === 0, status: up.code === 0 ? 'done' : 'failed', reasons: up.code === 0 ? [] : ['docker compose up failed.'], warnings, output: up.stderr || up.stdout };
    }
    const args = plan.action === 'start' ? composeArgs.start(project, file) : plan.action === 'stop' ? composeArgs.stop(project, file) : composeArgs.down(project, file);
    const r = await runner.run(args);
    return { ...base, ok: r.code === 0, status: r.code === 0 ? 'done' : 'failed', reasons: r.code === 0 ? [] : [`docker compose ${plan.action} failed.`], warnings: [], output: r.stderr || r.stdout };
  }
}
