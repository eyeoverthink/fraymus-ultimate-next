// Step 9 in the core: projects and jobs for the owner, approvals only by the owner signed in, a
// model job driven through the gateway, and receipts for every step on the one signed chain.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore, type Core } from '../src/index.ts';
import { verifyLog } from '../../receipts/src/index.ts';
import { hashEmbedder } from '../../knowledge/test/helpers.ts';
import type { ToolHandler } from '../../agents/src/tools/agent_loop.ts';

const PASSWORD = 'correct horse battery staple';
let dir: string;
let core: Core;
let base: string;
let owner: { cookie: string; csrf: string };
let agent: string;
let model: Server;
let modelUrl: string;
let modelCalls: any[] = [];
const ran: Array<{ tool: string; args: Record<string, unknown> }> = [];

const fake = (name: string, content: string): ToolHandler => async (args) => {
  ran.push({ tool: name, args });
  return { ok: true, content, summary: content };
};

async function call(method: string, path: string, opts: { body?: unknown; auth?: 'owner' | 'agent' | null } = {}) {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if ((opts.auth === undefined ? 'owner' : opts.auth) === 'owner') Object.assign(headers, { cookie: owner.cookie, 'x-csrf-token': owner.csrf });
  if (opts.auth === 'agent') headers.authorization = `Bearer ${agent}`;
  const res = await fetch(base + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function until(pid: string, id: string, status: string) {
  for (let i = 0; i < 200; i++) {
    const j = await call('GET', `/api/agent/projects/${pid}/jobs/${id}`);
    if (j.body.status === status) return j.body;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`job never reached ${status}`);
}

before(async () => {
  model = createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    const body = JSON.parse(text || '{}');
    modelCalls.push(body);
    res.setHeader('content-type', 'application/json');
    const first = modelCalls.length === 1;
    res.end(
      JSON.stringify({
        object: 'chat.completion',
        choices: [
          first
            ? { finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'query_knowledge_base', arguments: '{"query":"water"}' } }] } }
            : { finish_reason: 'stop', message: { role: 'assistant', content: 'Boil it for a minute.' } },
        ],
      }),
    );
  });
  await new Promise<void>((r) => model.listen(0, '127.0.0.1', () => r()));
  modelUrl = `http://127.0.0.1:${(model.address() as { port: number }).port}`;

  dir = mkdtempSync(join(tmpdir(), 'fraymus-core-agents-'));
  // A skills folder and registry like agent-exam-platform's: one skill registered and passed, one edited since.
  const skills = join(dir, 'skills');
  for (const [name, text] of [['water-check', '---\nname: water-check\ndescription: Check water safety\n---\nBoil first.\n'], ['edited', '---\nname: edited\n---\nNew text\n']]) {
    mkdirSync(join(skills, name), { recursive: true });
    writeFileSync(join(skills, name, 'SKILL.md'), text);
  }
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  writeFileSync(
    join(dir, 'registry.json'),
    JSON.stringify({
      components: [
        { id: 'water-check', version: '1.0.0', artifact_hash: `sha256:${sha('---\nname: water-check\ndescription: Check water safety\n---\nBoil first.\n')}`, verification: { gate_pass_id: 'abc' }, status: 'active' },
        { id: 'edited', version: '1.0.0', artifact_hash: sha('old text'), verification: { pass: true }, status: 'active' },
      ],
      skills: [],
    }),
  );

  core = await createCore({
    dataDir: join(dir, 'data'),
    port: 0,
    knowledge: { embed: hashEmbedder },
    agents: {
      skillsDir: skills,
      skillRegistryFile: join(dir, 'registry.json'),
      tools: {
        query_knowledge_base: fake('query_knowledge_base', 'Boil water for one minute.'),
        run_shell: fake('run_shell', 'exit 0'),
      },
    },
  });
  base = (await core.listen()).url;
  const res = await fetch(base + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: PASSWORD }) });
  owner = { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], csrf: (await res.json()).csrf };
  agent = (await call('POST', '/api/tokens', { body: { name: 'maestro' } })).body.token;
  assert.equal((await call('PUT', '/api/providers/ollama/settings', { body: { values: { baseUrl: modelUrl } } })).status, 200);
});

after(async () => {
  await core.close();
  await new Promise((r) => model.close(r));
  rmSync(dir, { recursive: true, force: true });
});

test('a risky action waits for the owner; an agent token can neither see nor decide it', async () => {
  const pid = (await call('POST', '/api/agent/projects', { body: { title: 'Box chores', budget: 10 } })).body.id;
  const queued = await call('POST', `/api/agent/projects/${pid}/jobs`, { body: { tool: 'run_shell', args: { command: 'secret-arg ls' } } });
  assert.equal(queued.status, 200, JSON.stringify(queued.body));
  const job = await until(pid, queued.body.id, 'approval');
  assert.equal(job.steps[0].reason, 'runs a shell command');
  assert.equal(ran.length, 0);

  assert.equal((await call('GET', `/api/agent/projects/${pid}/jobs`, { auth: 'agent' })).status, 403);
  assert.equal((await call('POST', `/api/agent/projects/${pid}/jobs/${job.id}/decide`, { auth: 'agent', body: { step: job.steps[0].id, approve: true } })).status, 403);
  assert.equal((await call('POST', `/api/agent/projects/${pid}/jobs/${job.id}/decide`, { body: { step: 'wrong', approve: true } })).status, 400);

  const decided = await call('POST', `/api/agent/projects/${pid}/jobs/${job.id}/decide`, { body: { step: job.steps[0].id, approve: true } });
  assert.equal(decided.status, 200);
  const done = await until(pid, job.id, 'done');
  assert.equal(done.steps[0].result.content, 'exit 0');
  assert.deepEqual(ran.map((r) => r.tool), ['run_shell']);

  const again = await call('POST', `/api/agent/projects/${pid}/jobs`, { body: { tool: 'run_shell', args: { command: 'x' }, key: 'k1' } });
  assert.equal((await call('POST', `/api/agent/projects/${pid}/jobs`, { body: { tool: 'run_shell', args: { command: 'x' }, key: 'k1' } })).body.id, again.body.id);
  assert.equal((await call('POST', `/api/agent/projects/${pid}/jobs`, { body: { tool: 'run_shell', args: { command: 'y' }, key: 'k1' } })).status, 400);

  const chain = readFileSync(core.state.chain.log.file, 'utf8');
  const types = chain.trim().split('\n').map((l) => JSON.parse(l).type);
  for (const t of ['INTENT', 'HELD', 'APPROVAL', 'TOOL_CALL', 'TOOL_RESULT']) assert.ok(types.includes(t), t);
  assert.ok(!chain.includes('secret-arg'), 'arguments appear only as digests');
  assert.equal((await verifyLog(chain, core.state.chain.signer.publicKey)).ok, true);
});

test('a model job works through the gateway: one tool, then the answer', async () => {
  const pid = (await call('POST', '/api/agent/projects', { body: { title: 'Questions' } })).body.id;
  const q = await call('POST', `/api/agent/projects/${pid}/jobs`, { body: { text: 'How do I make water safe?', model: 'fraymus-local' } });
  assert.equal(q.status, 200, JSON.stringify(q.body));
  const done = await until(pid, q.body.id, 'done');
  assert.equal(done.reply, 'Boil it for a minute.');
  assert.deepEqual(done.steps.map((s: { tool: string; status: string }) => [s.tool, s.status]), [['query_knowledge_base', 'done']]);
  assert.deepEqual(modelCalls[0].tools.map((t: { function: { name: string } }) => t.function.name).sort(), ['query_knowledge_base', 'run_shell'], 'the model is offered the tools this profile may use');
  assert.match(modelCalls[1].messages.at(-1).content, /Boil water for one minute/);

  assert.equal((await call('POST', `/api/agent/projects/${pid}/jobs`, { body: { text: 'x', model: 'no-such-route' } })).status, 400);
  assert.equal((await call('POST', `/api/agent/projects/${pid}/jobs`, { body: { tool: 'run_shell', mode: 'plan' } })).status, 200);
});

test('the tool table shows the policy, and only gate-passed, unchanged skills are listed', async () => {
  const t = await call('GET', '/api/agent/tools');
  const shell = t.body.tools.find((x: { name: string }) => x.name === 'run_shell');
  assert.deepEqual(shell.rules.duet, { plan: 'deny', ask: 'ask', supervised: 'ask', full: 'ask' });
  assert.equal(shell.rules.grok.supervised, 'deny');
  const s = await call('GET', '/api/agent/skills');
  assert.deepEqual(s.body.skills.map((x: { name: string }) => x.name), ['water-check']);
  assert.equal(core.state.agents.skills!.check('edited').reason, 'SKILL.md changed since it was registered');
});
