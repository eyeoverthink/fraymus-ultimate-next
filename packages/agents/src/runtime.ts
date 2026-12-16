// The one agent runtime.
//
// The original had three that didn't talk: the admin's Duet (profiles, risk levels, Approve/Deny
// cards, watchers), Ouroboros's coordinator (projects with budgets, idempotent jobs, approvals bound
// to an operator and a step, policy checked at execution, no replay of an interrupted action) and
// ECS (blueprints with a dry-run executor). This runtime is Ouroboros's coordinator, rewritten in
// TypeScript on node:sqlite, using Duet's profiles and risk levels as its policy and the box's one
// signed receipt chain for every decision.
//
// The rules, each with a test in test/runtime.test.ts (ported from fraymus-ouroboros
// tests/test_runtime.py):
//   - Policy is checked when an action is about to run, not only when the model is prompted. A tool
//     the profile or mode doesn't allow is denied; plan mode only reads; ask mode asks for every
//     action; a high-risk action asks in supervised mode; in full mode it runs, except the actions
//     that always ask (shell, hardware that moves, MCP tools not marked read-only, unclassified).
//   - An approval belongs to the job's owner and to one step. Anyone else, or another step id, is
//     refused. A denial ends the job; a decision after expiry ends it as expired. Nothing runs
//     without a decision when one is needed.
//   - A job key (idempotency key) returns the same job for the same input and is refused for
//     different input. Each model call and each action costs one unit of the project's budget;
//     at the limit the job fails.
//   - An action that was running when the process stopped is never run again: on restart the job
//     goes to review. An approved action that never started goes to review too.
//   - A job pinned to a model's digest fails rather than run on a changed model.
//   - The same non-read action twice in one job stops it for review.
//   - Cancel stops dispatch; a result that arrives after it is kept but changes nothing.

import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { classifyToolCall } from './duet/risk.ts';
import { profiles as DUET_PROFILES } from './duet/profiles.ts';
import type { ToolHandler, ToolResult } from './tools/agent_loop.ts';

export type Profile = keyof typeof DUET_PROFILES;
export type Mode = 'plan' | 'ask' | 'supervised' | 'full';
export const MODES: readonly Mode[] = ['plan', 'ask', 'supervised', 'full'];
export const PROFILES = Object.keys(DUET_PROFILES) as Profile[];

export type JobStatus = 'queued' | 'running' | 'approval' | 'done' | 'failed' | 'denied' | 'expired' | 'cancelled' | 'review';
export const TERMINAL: ReadonlySet<JobStatus> = new Set(['done', 'failed', 'denied', 'expired', 'cancelled', 'review']);
export type StepStatus = 'ready' | 'approval' | 'running' | 'done' | 'failed' | JobStatus;

export type Step = {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  status: StepStatus;
  risk: 'low' | 'high';
  reason: string;
  expires?: number;
  approved?: boolean;
  operator?: string;
  decided?: number;
  started?: number;
  finished?: number;
  result?: { ok: boolean; content: string; summary: string };
  sha256?: string;
};

export type Job = {
  id: string;
  project: string;
  owner: string;
  text: string;
  profile: Profile;
  mode: Mode;
  tool: string;
  args: Record<string, unknown>;
  model: string;
  modelDigest: string | null;
  status: JobStatus;
  steps: Step[];
  reply: string;
  created: number;
};

/** What the model chose: one action, or the final answer. */
export type Decision = { tool: string; args?: Record<string, unknown> } | { finish: true; reply: string };

export type PlanInput = { job: Job; catalog: Array<{ name: string; risk: 'low' | 'high' }>; history: Array<{ tool: string; status: string; result?: string }> };

export type RuntimeDeps = {
  /** The database file (or ':memory:'). */
  file: string;
  /** The tools that exist. Policy decides which a job may use. */
  tools: () => Record<string, ToolHandler>;
  /** Ask the model for the next action. Needed only for jobs without a direct tool. */
  plan?: (input: PlanInput) => Promise<Decision>;
  /** Installed models and their digests, for pinning. */
  models?: () => Promise<Record<string, string>>;
  /** MCP tools marked read-only per server (see the MCP client's allow-lists). */
  mcpReadOnly?: () => Record<string, string[]>;
  /** Append one record to the signed receipt chain. */
  receipt?: (r: { type: 'INTENT' | 'TOOL_CALL' | 'TOOL_RESULT' | 'APPROVAL' | 'HELD'; what: string; who: string }) => Promise<unknown>;
  now?: () => number;
  approvalTtlMs?: number;
  maxSteps?: number;
};

export const APPROVAL_TTL_MS = 10 * 60_000;
export const MAX_STEPS = 24;
/** Tools that only read or compute; the same one twice in a job is allowed. */
export const READ_TOOLS = new Set([
  'web_search', 'browse_url', 'query_knowledge_base', 'read_skill', 'list_capabilities', 'analyze_image',
  'memory_recall', 'memory_reflect', 'flygnn_associate', 'flygnn_predict', 'flygnn_prime',
]);

const canon = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canon).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(',')}}`
      : JSON.stringify(v ?? null);
export const digest = (v: unknown) => createHash('sha256').update(canon(v)).digest('hex');

export class RuntimeError extends Error {}

/** Which tools a profile may use in a mode (Duet's profile scopes; plan mode only reads). */
export function profileAllows(profile: Profile, mode: Mode, name: string, mcpReadOnly: Record<string, string[]> = {}): boolean {
  const reference = ['query_knowledge_base', 'read_skill', 'list_capabilities', 'memory_recall'].includes(name);
  const research = reference || ['web_search', 'browse_url', 'memory_reflect', 'flygnn_associate', 'flygnn_predict', 'flygnn_prime'].includes(name);
  if (mode === 'plan') return reference;
  switch (profile) {
    case 'duet':
      return true;
    case 'dot':
      return reference || ['generate_image', 'synthesize_audio', 'analyze_image', 'render_video', 'generate_video'].includes(name);
    case 'grok':
      return research || (name.startsWith('mcp__') && classifyToolCall(name, {}, { mcpReadOnly }).level === 'low');
    case 'claude':
      return research || ['run_shell', 'execute_python', 'memory_retain'].includes(name) || name.startsWith('mcp__');
  }
}

/** Actions that ask even in full mode. */
function alwaysAsks(name: string, args: Record<string, unknown>, mcpReadOnly: Record<string, string[]>): boolean {
  if (name === 'run_shell') return true;
  if (name === 'hardware_bridge' && String(args.action ?? '') === 'mqtt_publish') return true;
  if (name.startsWith('mcp__')) return classifyToolCall(name, args, { mcpReadOnly }).level === 'high';
  return false;
}

export type Rule = { rule: 'allow' | 'ask' | 'deny'; risk: 'low' | 'high'; reason: string };

/** The policy, applied when an action is about to run. */
export function policy(profile: Profile, mode: Mode, name: string, args: Record<string, unknown>, known: ReadonlySet<string>, mcpReadOnly: Record<string, string[]> = {}): Rule {
  if (!known.has(name)) return { rule: 'deny', risk: 'high', reason: 'no such tool' };
  if (!profileAllows(profile, mode, name, mcpReadOnly)) return { rule: 'deny', risk: 'high', reason: `not allowed for ${profile} in ${mode} mode` };
  const risk = classifyToolCall(name, args, { mcpReadOnly });
  if (risk.reason === 'unclassified tool') return { rule: 'deny', risk: 'high', reason: 'an unclassified tool never runs unattended' };
  if (mode === 'ask') return { rule: 'ask', risk: risk.level, reason: 'ask mode asks before every action' };
  if (risk.level === 'low') return { rule: 'allow', risk: 'low', reason: risk.reason };
  if (mode === 'full' && !alwaysAsks(name, args, mcpReadOnly)) return { rule: 'allow', risk: 'high', reason: `${risk.reason}; full mode` };
  return { rule: 'ask', risk: 'high', reason: risk.reason };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL, budget INTEGER NOT NULL, spent INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, project TEXT NOT NULL, request TEXT NOT NULL, signature TEXT NOT NULL, body TEXT NOT NULL, UNIQUE (project, request));
`;

export type SubmitInput = {
  project: string;
  text?: string;
  tool?: string;
  args?: Record<string, unknown>;
  profile?: string;
  mode?: string;
  model?: string;
  /** Idempotency key: the same key and input return the same job. */
  key?: string;
};

export class Runtime {
  readonly db: DatabaseSync;
  private d: RuntimeDeps;
  private now: () => number;
  private ttl: number;
  private maxSteps: number;
  private running = new Map<string, Promise<void>>();
  private cancelled = new Set<string>();
  private closed = false;

  constructor(deps: RuntimeDeps) {
    this.d = deps;
    this.now = deps.now ?? Date.now;
    this.ttl = deps.approvalTtlMs ?? APPROVAL_TTL_MS;
    this.maxSteps = deps.maxSteps ?? MAX_STEPS;
    this.db = new DatabaseSync(deps.file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;' + SCHEMA);
  }

  /** Stops dispatching. A job mid-action is found by recover() on the next start and goes to review. */
  close(): void {
    this.closed = true;
    this.db.close();
  }

  // --- storage

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  private load(id: string): Job {
    const row = this.db.prepare('SELECT body FROM jobs WHERE id = ?').get(id) as { body: string } | undefined;
    if (!row) throw new RuntimeError('Job not found');
    return JSON.parse(row.body) as Job;
  }

  private save(job: Job): void {
    this.db.prepare('UPDATE jobs SET body = ? WHERE id = ?').run(JSON.stringify(job), job.id);
  }

  private project(owner: string, id: string): { id: string; title: string; budget: number; spent: number } {
    const row = this.db.prepare('SELECT id, title, budget, spent FROM projects WHERE owner = ? AND id = ?').get(owner, id) as
      | { id: string; title: string; budget: number; spent: number }
      | undefined;
    if (!row) throw new RuntimeError('Project not found for this owner');
    return row;
  }

  private charge(project: string): void {
    const r = this.db.prepare('UPDATE projects SET spent = spent + 1 WHERE id = ? AND spent < budget').run(project);
    if (!Number(r.changes)) throw new RuntimeError('Project action budget reached');
  }

  private async note(type: 'INTENT' | 'TOOL_CALL' | 'TOOL_RESULT' | 'APPROVAL' | 'HELD', what: string, who: string) {
    if (this.d.receipt) await this.d.receipt({ type, what, who });
  }

  private stop(job: Job, status: JobStatus, reply: string): void {
    job.status = status;
    job.reply = reply;
    const last = job.steps.at(-1);
    if (last && ['approval', 'ready', 'running'].includes(last.status)) last.status = status;
    this.save(job);
  }

  // --- public API

  createProject(owner: string, title: string, budget = 200): string {
    if (!Number.isInteger(budget) || budget < 1 || budget > 10_000) throw new RuntimeError('Budget must be 1 to 10000 actions');
    const id = randomUUID();
    this.db.prepare('INSERT INTO projects (id, owner, title, budget) VALUES (?, ?, ?, ?)').run(id, owner, title.slice(0, 120), budget);
    return id;
  }

  projects(owner: string) {
    return this.db.prepare('SELECT id, title, budget, spent FROM projects WHERE owner = ? ORDER BY rowid DESC').all(owner);
  }

  jobs(owner: string, project: string): Job[] {
    this.project(owner, project);
    this.expireDue();
    return (this.db.prepare('SELECT body FROM jobs WHERE project = ? ORDER BY rowid DESC LIMIT 100').all(project) as Array<{ body: string }>).map((r) => JSON.parse(r.body));
  }

  job(owner: string, project: string, id: string): Job {
    this.project(owner, project);
    const job = this.load(id);
    if (job.project !== project) throw new RuntimeError('Job not found');
    return job;
  }

  /** Queue a job. Returns its id; the same key with the same input returns the earlier job. */
  async submit(owner: string, input: SubmitInput): Promise<string> {
    const profile = (input.profile ?? 'duet') as Profile;
    const mode = (input.mode ?? 'supervised') as Mode;
    if (!PROFILES.includes(profile) || !MODES.includes(mode)) throw new RuntimeError('Unknown profile or mode');
    const tool = input.tool ?? '';
    const args = input.args ?? {};
    const text = String(input.text ?? tool).slice(0, 8000);
    if (typeof tool !== 'string' || typeof args !== 'object' || Array.isArray(args)) throw new RuntimeError('Invalid job parameters');
    const spec = { text, profile, mode, model: input.model ?? '', tool, args };
    if (JSON.stringify(spec).length > 64_000) throw new RuntimeError('Job too large');
    const signature = digest(spec);
    const request = String(input.key ?? randomUUID()).slice(0, 128);
    const needsModel = !tool;
    let modelDigest: string | null = null;
    if (needsModel) {
      if (!spec.model) throw new RuntimeError('Choose a model for a job without a direct tool.');
      const installed = this.d.models ? await this.d.models() : null;
      if (installed) {
        if (!(spec.model in installed)) throw new RuntimeError('That model is not installed.');
        modelDigest = installed[spec.model];
      }
    }
    const job: Job = { id: randomUUID(), project: input.project, owner, ...spec, modelDigest, status: 'queued', steps: [], reply: '', created: this.now() };
    const out = this.tx(() => {
      this.project(owner, input.project);
      const prior = this.db.prepare('SELECT id, signature FROM jobs WHERE project = ? AND request = ?').get(input.project, request) as
        | { id: string; signature: string }
        | undefined;
      if (prior) {
        if (prior.signature !== signature) throw new RuntimeError('That job key was already used with different input');
        return { id: prior.id, fresh: false };
      }
      this.db.prepare('INSERT INTO jobs (id, project, request, signature, body) VALUES (?, ?, ?, ?, ?)').run(job.id, input.project, request, signature, JSON.stringify(job));
      return { id: job.id, fresh: true };
    });
    if (out.fresh) {
      await this.note('INTENT', `job ${job.id} queued: ${tool ? `tool ${tool}` : `model ${spec.model}`}, profile ${profile}, mode ${mode}`, owner);
      this.schedule(job.id);
    }
    return out.id;
  }

  /** A person's decision on the pending step. Only the job's owner, only that step. */
  async decide(owner: string, project: string, jobId: string, stepId: string, approve: boolean): Promise<void> {
    if (typeof approve !== 'boolean') throw new RuntimeError('Expected an explicit decision');
    const result = this.tx(() => {
      this.project(owner, project);
      const job = this.load(jobId);
      const step = job.steps.at(-1);
      if (job.project !== project || job.owner !== owner || job.status !== 'approval' || !step || step.id !== stepId) {
        throw new RuntimeError('No matching pending approval');
      }
      if (this.now() >= (step.expires ?? 0)) {
        this.stop(job, 'expired', 'Approval expired.');
        return { job, outcome: 'expired' as const };
      }
      Object.assign(step, { approved: approve, operator: owner, decided: this.now() });
      if (!approve) {
        this.stop(job, 'denied', 'The owner denied the action. Nothing further was run.');
        return { job, outcome: 'denied' as const };
      }
      job.status = 'queued';
      step.status = 'ready';
      this.save(job);
      return { job, outcome: 'approved' as const };
    });
    const step = result.job.steps.at(-1)!;
    await this.note('APPROVAL', `job ${jobId} step ${step.tool} ${result.outcome}`, owner);
    if (result.outcome === 'approved') this.schedule(jobId);
  }

  async cancel(owner: string, project: string, jobId: string): Promise<void> {
    const job = this.job(owner, project, jobId);
    this.cancelled.add(jobId);
    if (!TERMINAL.has(job.status)) {
      this.tx(() => {
        const fresh = this.load(jobId);
        if (!TERMINAL.has(fresh.status)) this.stop(fresh, 'cancelled', 'Stopped. An action already handed to a tool may still finish.');
      });
      await this.note('HELD', `job ${jobId} cancelled`, owner);
    }
  }

  /** After a restart: running actions go to review (never replayed), stale approvals expire, the rest resume. */
  recover(): string[] {
    const resume: string[] = [];
    this.tx(() => {
      const rows = this.db
        .prepare("SELECT body FROM jobs WHERE json_extract(body, '$.status') IN ('running', 'queued', 'approval')")
        .all() as Array<{ body: string }>;
      for (const r of rows) {
        const job = JSON.parse(r.body) as Job;
        const last = job.steps.at(-1);
        if (job.status === 'approval') {
          if ((last?.expires ?? 0) <= this.now()) this.stop(job, 'expired', 'Approval expired.');
          continue;
        }
        if (last?.status === 'running') {
          this.stop(job, 'review', 'An action was interrupted. Check its outcome before retrying; it is not run again.');
          continue;
        }
        if (last?.status === 'ready' && last.approved) {
          this.stop(job, 'review', 'Restarted before an approved action began. Submit again to approve a fresh run.');
          continue;
        }
        job.status = 'queued';
        this.save(job);
        resume.push(job.id);
      }
    });
    for (const id of resume) this.schedule(id);
    return resume;
  }

  /** Resolves when the job's current run has finished (for callers and tests). */
  async settled(jobId: string): Promise<Job> {
    while (this.running.has(jobId)) await this.running.get(jobId);
    return this.load(jobId);
  }

  // --- execution

  private expireDue(): void {
    this.tx(() => {
      const rows = this.db.prepare("SELECT body FROM jobs WHERE json_extract(body, '$.status') = 'approval'").all() as Array<{ body: string }>;
      for (const r of rows) {
        const job = JSON.parse(r.body) as Job;
        if ((job.steps.at(-1)?.expires ?? 0) <= this.now()) this.stop(job, 'expired', 'Approval expired.');
      }
    });
  }

  private schedule(jobId: string): void {
    if (this.running.has(jobId) || this.closed) return;
    const run = (async () => {
      await new Promise((r) => setImmediate(r));
      try {
        while (!this.closed && (await this.tick(jobId))) {
          /* next step */
        }
      } catch (e) {
        if (this.closed) return;
        this.tx(() => {
          const job = this.load(jobId);
          if (!TERMINAL.has(job.status)) this.stop(job, 'failed', (e instanceof Error ? e.message : String(e)).slice(0, 1000));
        });
      }
    })().finally(() => this.running.delete(jobId));
    this.running.set(jobId, run);
  }

  private async planNext(job: Job, known: ReadonlySet<string>): Promise<Decision> {
    if (job.tool) return { tool: job.tool, args: job.args };
    if (job.modelDigest !== null && this.d.models) {
      const now = (await this.d.models())[job.model];
      if (now !== job.modelDigest) throw new RuntimeError('The model changed or is gone since this job was queued. Review it and submit again.');
    }
    if (!this.d.plan) throw new RuntimeError('No model planner is set up.');
    this.tx(() => this.charge(job.project));
    const ro = this.d.mcpReadOnly?.() ?? {};
    const catalog = [...known]
      .filter((n) => profileAllows(job.profile, job.mode, n, ro))
      .map((name) => ({ name, risk: classifyToolCall(name, {}, { mcpReadOnly: ro }).level }));
    const history = job.steps.slice(-5).map((s) => ({ tool: s.tool, status: s.status, result: s.result?.content.slice(0, 1800) }));
    const decision = await this.d.plan({ job, catalog, history });
    if (!decision || typeof decision !== 'object') throw new RuntimeError('The model gave no usable action');
    if ('tool' in decision && (typeof decision.tool !== 'string' || (decision.args !== undefined && (typeof decision.args !== 'object' || Array.isArray(decision.args))))) {
      throw new RuntimeError('The model gave a malformed action');
    }
    return decision;
  }

  /** One step. Returns true while the job should keep going. */
  private async tick(jobId: string): Promise<boolean> {
    const tools = this.d.tools();
    const known = new Set(Object.keys(tools));
    const ro = this.d.mcpReadOnly?.() ?? {};

    const start = this.tx(() => {
      const job = this.load(jobId);
      if (job.status !== 'queued' && job.status !== 'running') return null;
      const last = job.steps.at(-1);
      const pending = !!last && (last.status === 'ready' || last.status === 'running');
      if (!pending && job.steps.length >= this.maxSteps) {
        this.stop(job, 'failed', 'Action limit reached. Review the receipts before continuing.');
        return null;
      }
      job.status = 'running';
      this.save(job);
      return { job, pending };
    });
    if (!start) return false;
    const decision = start.pending ? null : await this.planNext(start.job, known);

    const claim = this.tx(() => {
      const job = this.load(jobId);
      if (job.status !== 'running' || this.cancelled.has(jobId)) return null;
      let step: Step;
      if (decision) {
        if ('finish' in decision) {
          this.stop(job, 'done', String(decision.reply ?? '').slice(0, 16_000));
          return null;
        }
        const args = decision.args ?? {};
        const repeated = job.steps.filter((s) => s.tool === decision.tool && digest(s.args) === digest(args));
        if (repeated.length && (!READ_TOOLS.has(decision.tool) || repeated.length > 1)) {
          this.stop(job, 'review', 'The same action came up again. Look at the earlier result first.');
          return null;
        }
        const r = policy(job.profile, job.mode, decision.tool, args, known, ro);
        step = { id: randomUUID(), tool: decision.tool, args, status: 'ready', risk: r.risk, reason: r.reason };
        job.steps.push(step);
      } else {
        step = job.steps.at(-1)!;
      }
      // Policy again, at execution, with what is true now.
      const rule = policy(job.profile, job.mode, step.tool, step.args, known, ro);
      if (rule.rule === 'deny') {
        this.stop(job, 'denied', `Not permitted: ${rule.reason}.`);
        return { job, step, event: 'denied' as const };
      }
      if (rule.rule === 'ask' && step.status !== 'running') {
        if (!step.approved) {
          Object.assign(step, { status: 'approval', expires: this.now() + this.ttl, reason: rule.reason });
          job.status = 'approval';
          this.save(job);
          return { job, step, event: 'ask' as const };
        }
        if ((step.expires ?? 0) <= this.now()) {
          this.stop(job, 'expired', 'The approval expired before the action began.');
          return { job, step, event: 'expired' as const };
        }
      }
      this.charge(job.project);
      Object.assign(step, { status: 'running', started: this.now() });
      this.save(job);
      return { job, step, event: 'run' as const };
    });
    if (!claim) return false;
    const { step, event } = claim;
    const who = claim.job.owner;
    if (event === 'denied') {
      await this.note('HELD', `job ${jobId} ${step.tool} denied by policy (${claim.job.profile}/${claim.job.mode})`, who);
      return false;
    }
    if (event === 'ask') {
      await this.note('HELD', `job ${jobId} ${step.tool} waits for approval (${step.reason})`, who);
      return false;
    }
    if (event === 'expired') {
      await this.note('APPROVAL', `job ${jobId} step ${step.tool} expired`, who);
      return false;
    }
    await this.note('TOOL_CALL', `job ${jobId} ${step.tool} args ${digest(step.args).slice(0, 16)}`, who);

    let result: ToolResult;
    try {
      const handler = tools[step.tool];
      if (!handler) throw new RuntimeError('The tool went away');
      result = await handler(step.args, { request: claim.job.text });
    } catch (e) {
      result = { ok: false, content: (e instanceof Error ? e.message : String(e)).slice(0, 1200), summary: `${step.tool} failed` };
    }
    const kept = { ok: result.ok, content: String(result.content ?? '').slice(0, 600_000), summary: String(result.summary ?? '').slice(0, 500) };

    const after = this.tx(() => {
      const job = this.load(jobId);
      const s = job.steps.at(-1)!;
      Object.assign(s, { result: kept, finished: this.now(), sha256: digest(kept) });
      if (job.status === 'cancelled') {
        this.save(job);
        return { job, more: false, late: true };
      }
      s.status = kept.ok ? 'done' : 'failed';
      if (!kept.ok && job.tool) {
        this.stop(job, 'failed', kept.content || `${s.tool} failed`);
        return { job, more: false, late: false };
      }
      if (job.tool) {
        this.stop(job, 'done', `${s.tool} returned a result. Review the receipt.`);
        return { job, more: false, late: false };
      }
      this.save(job);
      return { job, more: true, late: false };
    });
    await this.note('TOOL_RESULT', `job ${jobId} ${step.tool} ${kept.ok ? 'ok' : 'failed'}${after.late ? ' after cancel' : ''} sha256 ${digest(kept).slice(0, 16)}`, who);
    return after.more && !this.cancelled.has(jobId);
  }
}
