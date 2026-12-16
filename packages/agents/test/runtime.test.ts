// The one runtime, held to the cases of fraymus-ouroboros tests/test_runtime.py (denial, expiry,
// operator binding, policy at execution, recovery, idempotency and budget, no replay, a changed
// model, stop after the model started, failed results kept), with Duet's profiles and risk levels.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { policy, Runtime, RuntimeError, type Decision, type RuntimeDeps } from '../src/runtime.ts';
import type { ToolHandler } from '../src/tools/agent_loop.ts';

const ok = (content: string): ToolHandler => async () => ({ ok: true, content, summary: content });

function setup(extra: Partial<RuntimeDeps> = {}, file?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'runtime-'));
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const receipts: Array<{ type: string; what: string; who: string }> = [];
  const track = (name: string, fn: ToolHandler): ToolHandler => async (args, ctx) => {
    calls.push({ tool: name, args });
    return fn(args, ctx);
  };
  const tools: Record<string, ToolHandler> = {
    web_search: track('web_search', ok('results')),
    query_knowledge_base: track('query_knowledge_base', ok('kb')),
    run_shell: track('run_shell', ok('exit 0')),
    execute_python: track('execute_python', ok('42')),
    generate_video: track('generate_video', ok('queued')),
    render_video: track('render_video', ok('video.mp4')),
    mcp__notes__list_notes: track('mcp__notes__list_notes', ok('notes')),
    mcp__notes__delete_note: track('mcp__notes__delete_note', ok('deleted')),
    mystery_gadget: track('mystery_gadget', ok('?')),
    broken: track('broken', async () => ({ ok: false, content: 'checks failed: syntax', summary: 'failed' })),
  };
  const rt = new Runtime({
    file: file ?? join(dir, 'runtime.db'),
    tools: () => tools,
    mcpReadOnly: () => ({ notes: ['list_notes'] }),
    receipt: async (r) => {
      receipts.push(r);
    },
    ...extra,
  });
  const pid = rt.createProject('alice', 'Acceptance', 50);
  return { rt, pid, calls, receipts, dir, tools, done: () => (rt.close(), rmSync(dir, { recursive: true, force: true })) };
}

async function until(rt: Runtime, owner: string, pid: string, id: string, status: string) {
  for (let i = 0; i < 200; i++) {
    const j = await rt.settled(id);
    if (j.status === status) return rt.job(owner, pid, id);
    if (!['queued', 'running'].includes(j.status)) assert.fail(`job ${id} is ${j.status}, wanted ${status}: ${j.reply}`);
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail(`timed out waiting for ${status}`);
}

test('an approval belongs to the owner and one step; a denial ends the job; an expired approval runs nothing', async () => {
  const s = setup();
  const jid = await s.rt.submit('alice', { project: s.pid, tool: 'run_shell', args: { command: 'ls' } });
  const step = (await until(s.rt, 'alice', s.pid, jid, 'approval')).steps[0].id;
  await assert.rejects(s.rt.decide('eve', s.pid, jid, step, true), RuntimeError);
  await assert.rejects(s.rt.decide('alice', s.pid, jid, 'another', true), /No matching pending approval/);
  await s.rt.decide('alice', s.pid, jid, step, false);
  await assert.rejects(s.rt.decide('alice', s.pid, jid, step, true), /No matching pending approval/);
  assert.equal(s.rt.job('alice', s.pid, jid).status, 'denied');
  s.done();

  const late = setup({ approvalTtlMs: -1 });
  const second = await late.rt.submit('alice', { project: late.pid, tool: 'run_shell', args: { command: 'ls' } });
  const st = (await until(late.rt, 'alice', late.pid, second, 'approval')).steps[0].id;
  await late.rt.decide('alice', late.pid, second, st, true);
  assert.equal(late.rt.job('alice', late.pid, second).status, 'expired');
  assert.deepEqual(late.calls, []);
  assert.deepEqual(s.calls, []);
  late.done();
});

test('policy is applied when the action runs, not only in the prompt', async () => {
  const s = setup();
  const cases: Array<[string, string, string, string]> = [
    ['run_shell', 'plan', 'duet', 'denied'],
    ['web_search', 'ask', 'duet', 'approval'],
    ['run_shell', 'full', 'claude', 'approval'],
    ['execute_python', 'full', 'dot', 'denied'],
    ['render_video', 'full', 'claude', 'denied'],
    ['nonexistent', 'full', 'duet', 'denied'],
    ['mystery_gadget', 'full', 'duet', 'denied'],
    ['mcp__notes__delete_note', 'full', 'duet', 'approval'],
    ['mcp__notes__list_notes', 'supervised', 'grok', 'done'],
    ['mcp__notes__delete_note', 'supervised', 'grok', 'denied'],
    ['generate_video', 'supervised', 'duet', 'approval'],
    ['generate_video', 'full', 'duet', 'done'],
    ['query_knowledge_base', 'plan', 'duet', 'done'],
  ];
  for (const [tool, mode, profile, want] of cases) {
    const jid = await s.rt.submit('alice', { project: s.pid, tool, mode, profile });
    const job = await until(s.rt, 'alice', s.pid, jid, want);
    assert.equal(job.status, want, `${tool} ${mode} ${profile}`);
    await s.rt.cancel('alice', s.pid, jid);
  }
  assert.deepEqual(s.calls.map((c) => c.tool).sort(), ['generate_video', 'mcp__notes__list_notes', 'query_knowledge_base']);
  assert.equal(policy('duet', 'supervised', 'x', {}, new Set()).rule, 'deny');
  s.done();
});

test('a model job keeps going after a failed action, and asks again for a risky one', async () => {
  const plan: Decision[] = [
    { tool: 'broken', args: {} },
    { tool: 'web_search', args: { query: 'solar' } },
    { tool: 'run_shell', args: { command: 'echo hi' } },
    { finish: true, reply: 'Captured.' },
  ];
  const s = setup({
    plan: async () => plan.shift()!,
    models: async () => ({ 'llama3.1:8b': 'sha256:aaa' }),
  });
  s.tools.broken = async () => ({ ok: false, content: 'syntax error', summary: 'failed' });
  const jid = await s.rt.submit('alice', { project: s.pid, text: 'Look it up', model: 'llama3.1:8b' });
  // "broken" is unclassified, so policy denies it before it runs.
  assert.equal((await until(s.rt, 'alice', s.pid, jid, 'denied')).steps[0].tool, 'broken');
  s.done();

  const plan2: Decision[] = [{ tool: 'web_search', args: { query: 'solar' } }, { tool: 'run_shell', args: { command: 'echo hi' } }, { finish: true, reply: 'Captured.' }];
  const t = setup({ plan: async () => plan2.shift()!, models: async () => ({ m: 'd1' }) });
  t.tools.web_search = async () => ({ ok: false, content: 'search is offline', summary: 'offline' });
  const id = await t.rt.submit('alice', { project: t.pid, text: 'Look it up', model: 'm' });
  const waiting = await until(t.rt, 'alice', t.pid, id, 'approval');
  assert.deepEqual(waiting.steps.map((x) => [x.tool, x.status]), [['web_search', 'failed'], ['run_shell', 'approval']]);
  await t.rt.decide('alice', t.pid, id, waiting.steps[1].id, true);
  const done = await until(t.rt, 'alice', t.pid, id, 'done');
  assert.equal(done.reply, 'Captured.');
  assert.deepEqual(done.steps.map((x) => x.status), ['failed', 'done']);
  t.done();
});

test('a job key is idempotent, different input under it is refused, and the budget is enforced', async () => {
  const s = setup();
  const pid = s.rt.createProject('alice', 'Limited', 1);
  const jid = await s.rt.submit('alice', { project: pid, tool: 'render_video', key: 'export1', mode: 'full' });
  assert.equal(await s.rt.submit('alice', { project: pid, tool: 'render_video', key: 'export1', mode: 'full' }), jid);
  await until(s.rt, 'alice', pid, jid, 'done');
  await assert.rejects(s.rt.submit('alice', { project: pid, tool: 'render_video', key: 'export1', mode: 'full', args: { changed: true } }), /different input/);
  const over = await s.rt.submit('alice', { project: pid, tool: 'render_video', mode: 'full' });
  assert.match((await until(s.rt, 'alice', pid, over, 'failed')).reply, /budget reached/);
  assert.equal(s.calls.length, 1);
  assert.equal((s.rt.projects('alice') as Array<{ id: string; spent: number }>).find((p) => p.id === pid)!.spent, 1);
  await assert.rejects(s.rt.submit('bob', { project: pid, tool: 'render_video' }), /Project not found/);
  s.done();
});

test('an action interrupted by a restart is never run again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'runtime-replay-'));
  const file = join(dir, 'runtime.db');
  let entered!: () => void;
  const started = new Promise<void>((r) => (entered = r));
  let runs = 0;
  const first = setup({ tools: () => ({ render_video: async () => { runs++; entered(); return new Promise(() => {}); } }) }, file);
  const jid = await first.rt.submit('alice', { project: first.pid, tool: 'render_video', mode: 'full' });
  await started;
  assert.equal(first.rt.job('alice', first.pid, jid).status, 'running');

  // The process "stops" here; a new runtime opens the same database.
  const second = new Runtime({ file, tools: () => ({ render_video: async () => { runs++; return { ok: true, content: 'again', summary: '' }; } }) });
  assert.deepEqual(second.recover(), []);
  const job = second.job('alice', first.pid, jid);
  assert.equal(job.status, 'review');
  assert.match(job.reply, /not run again/);
  assert.equal(runs, 1);

  // An approved action that never started goes to review as well.
  const third = setup({}, join(dir, 'other.db'));
  const a = await third.rt.submit('alice', { project: third.pid, tool: 'run_shell', args: { command: 'ls' } });
  const step = (await until(third.rt, 'alice', third.pid, a, 'approval')).steps[0].id;
  third.rt.db.exec('BEGIN');
  const row = third.rt.db.prepare('SELECT body FROM jobs WHERE id = ?').get(a) as { body: string };
  const body = JSON.parse(row.body);
  Object.assign(body.steps[0], { status: 'ready', approved: true, operator: 'alice' });
  body.status = 'queued';
  third.rt.db.prepare('UPDATE jobs SET body = ? WHERE id = ?').run(JSON.stringify(body), a);
  third.rt.db.exec('COMMIT');
  const fourth = new Runtime({ file: join(dir, 'other.db'), tools: () => third.tools });
  fourth.recover();
  assert.equal(fourth.job('alice', third.pid, a).status, 'review');
  assert.deepEqual(third.calls, []);
  assert.ok(step);
  second.close();
  fourth.close();
  rmSync(dir, { recursive: true, force: true });
});

test('a job pinned to a model fails, uncharged, when the model changed', async () => {
  let digest = 'sha256:one';
  let planned = 0;
  const s = setup({ models: async () => ({ m: digest }), plan: async () => (planned++, { finish: true, reply: 'x' }) });
  const hold = await s.rt.submit('alice', { project: s.pid, text: 'Draft', model: 'm', key: 'pinned' });
  digest = 'sha256:two'; // the model changes before the job runs
  assert.equal(await s.rt.submit('alice', { project: s.pid, text: 'Draft', model: 'm', key: 'pinned' }), hold, 'a retry with the same key is the same job');
  const job = await until(s.rt, 'alice', s.pid, hold, 'failed');
  assert.match(job.reply, /model changed/);
  assert.equal(planned, 0);
  assert.equal((s.rt.projects('alice') as Array<{ spent: number }>)[0].spent, 0);
  await assert.rejects(s.rt.submit('alice', { project: s.pid, text: 'Draft', model: 'gone' }), /not installed/);
  s.done();
});

test('stopping a job while the model is thinking leaves no steps', async () => {
  let release!: () => void;
  let entered!: () => void;
  const thinking = new Promise<void>((r) => (entered = r));
  const s = setup({
    models: async () => ({ m: 'd' }),
    plan: async () => {
      entered();
      await new Promise<void>((r) => (release = r));
      return { tool: 'query_knowledge_base', args: { query: 'a' } };
    },
  });
  const jid = await s.rt.submit('alice', { project: s.pid, text: 'Make a note', model: 'm', mode: 'full' });
  await thinking;
  await s.rt.cancel('alice', s.pid, jid);
  release();
  const job = await s.rt.settled(jid);
  assert.equal(job.status, 'cancelled');
  assert.deepEqual(job.steps, []);
  assert.deepEqual(s.calls, []);
  s.done();
});

test('the same action twice stops for review; a failed result is kept with its receipt', async () => {
  const again: Decision[] = [{ tool: 'execute_python', args: { code: '1' } }, { tool: 'execute_python', args: { code: '1' } }];
  const s = setup({ models: async () => ({ m: 'd' }), plan: async () => again.shift()! });
  const jid = await s.rt.submit('alice', { project: s.pid, text: 'compute', model: 'm' });
  assert.match((await until(s.rt, 'alice', s.pid, jid, 'review')).reply, /same action/);
  assert.equal(s.calls.length, 1);

  const failing = await s.rt.submit('alice', { project: s.pid, tool: 'execute_python', args: { code: 'syntax(' } });
  s.tools.execute_python = async () => ({ ok: false, content: 'SyntaxError: line 1', summary: 'failed' });
  const job = await until(s.rt, 'alice', s.pid, failing, 'failed');
  assert.equal(job.steps[0].result?.content, 'SyntaxError: line 1');
  assert.ok(job.steps[0].sha256);
  const types = s.receipts.map((r) => r.type);
  assert.ok(types.includes('INTENT') && types.includes('TOOL_CALL') && types.includes('TOOL_RESULT'));
  assert.ok(!JSON.stringify(s.receipts).includes('syntax('), 'receipts carry a digest of the arguments, not the arguments');
  s.done();
});
