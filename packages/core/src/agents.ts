// The one agent runtime's place in the core (step 9).
//
// The owner creates projects with an action budget and queues jobs: a direct tool, or a request a
// model works through by choosing tools. Every action is checked against the job's profile and mode
// when it is about to run; risky ones wait for the owner's Approve or Deny; every queueing, action,
// result and decision is a receipt on the box's one signed chain (arguments and results only as
// digests). Agent tokens can't use these routes, so an agent can never approve its own action.
//
// Tools offered here: the knowledge base and the offline library (step 8), web search and the page
// reader when their services are configured, MCP tools on the owner's allow-lists, and skills that
// passed the agent-exam-platform gate. Step 10 adds the shared memory (memory_recall, memory_reflect,
// memory_retain) and flygnn's association tools when those services are set up. Shell and Python sandboxes need Docker, which only the
// installer holds; they are not offered by the core yet.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyLog } from '../../receipts/src/index.ts';
import type { AnchoredChain } from './anchor.ts';
import { HttpError, type Route, type RouteContext } from './http.ts';
import type { Gateway, ModelRoute } from '../../gateway/src/index.ts';
import type { KnowledgeState } from './knowledge.ts';
import type { MemoryState } from './memory.ts';
import {
  Runtime,
  RuntimeError,
  MODES,
  PROFILES,
  digest,
  policy,
  type Decision,
  type PlanInput,
} from '../../agents/src/runtime.ts';
import { SkillRegistry } from '../../agents/src/skills.ts';
import type { ToolHandler } from '../../agents/src/tools/agent_loop.ts';
import { AGENT_TOOL_SCHEMAS } from '../../agents/src/tools/registry.ts';
import { queryKnowledgeBase } from '../../agents/src/tools/knowledge_base.ts';
import { webSearch } from '../../agents/src/tools/web_search.ts';
import { browseUrl } from '../../agents/src/tools/browse_url.ts';
import { discoverMcp, loadMcpConfig, mcpToolHandlers, mcpToolSchemas, type McpConfig, type McpTool } from '../../agents/src/tools/mcp_client.ts';
import { READ_SKILL_SCHEMA } from '../../agents/src/tools/maestro_skills.ts';
import { FLYGNN_TOOL_SCHEMAS, MEMORY_TOOL_SCHEMAS, flygnnToolHandlers, memoryToolHandlers } from '../../agents/src/tools/memory.ts';

export interface AgentOptions {
  /** SearXNG, for web_search. */
  searxngUrl?: string;
  /** The page reader service, for browse_url. */
  browseUrl?: string;
  /** mcp.json: servers, each with its allow-list and read-only list. */
  mcpConfigFile?: string;
  /** The agent-exam-platform skills folder and registry.json. */
  skillsDir?: string;
  skillRegistryFile?: string;
  /** For tests. */
  tools?: Record<string, ToolHandler>;
}

export interface AgentState {
  runtime: Runtime;
  skills: SkillRegistry | null;
  mcp: { config: McpConfig; tools: McpTool[]; problems: string[] };
  refreshMcp(): Promise<void>;
  tools(): Record<string, ToolHandler>;
  close(): void;
}

/** The model's next action through the gateway, with OpenAI-style tool calling. */
function gatewayPlanner(gateway: Gateway, schemas: () => unknown[]) {
  return async ({ job, catalog, history }: PlanInput): Promise<Decision> => {
    const allowed = new Set(catalog.map((c) => c.name));
    const tools = (schemas() as Array<{ function: { name: string } }>).filter((s) => allowed.has(s.function.name));
    const messages = [
      {
        role: 'system',
        content:
          'You work for the owner of this box. Use one tool at a time when you need one; when you have the answer, reply in plain words without a tool. ' +
          'Some actions wait for the owner to approve them. Never claim a result you did not get from a tool.',
      },
      { role: 'user', content: job.text },
      ...history.map((h) => ({ role: 'user', content: `Earlier action ${h.tool} (${h.status}): ${h.result ?? ''}` })),
    ];
    const out = await gateway.chat({ model: job.model, messages, ...(tools.length ? { tools } : {}), temperature: 0 });
    const msg = (out.body.choices as Array<{ message?: { content?: string; tool_calls?: Array<{ function: { name: string; arguments: string } }> } }>)?.[0]?.message;
    const call = msg?.tool_calls?.[0];
    if (call) {
      let args: Record<string, unknown> = {};
      try {
        args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
      } catch {
        throw new RuntimeError('The model sent tool arguments that are not JSON');
      }
      return { tool: call.function.name, args };
    }
    return { finish: true, reply: msg?.content ?? '' };
  };
}

export function createAgents(opts: {
  dataDir: string;
  gateway: Gateway;
  knowledge: KnowledgeState;
  memory?: MemoryState;
  chain: AnchoredChain;
  routes: () => ModelRoute[];
  options?: AgentOptions;
}): AgentState {
  const o = opts.options ?? {};
  const skills = o.skillsDir && o.skillRegistryFile ? new SkillRegistry({ skillsDir: o.skillsDir, registryFile: o.skillRegistryFile }) : null;
  const mcp: AgentState['mcp'] = { config: { servers: {} }, tools: [], problems: [] };

  const tools = (): Record<string, ToolHandler> => {
    if (o.tools) return o.tools;
    const t: Record<string, ToolHandler> = {
      query_knowledge_base: (args) =>
        queryKnowledgeBase(String(args.query ?? ''), {
          searchDocuments: (q) => opts.knowledge.kb.search(q, { minFinalScore: 0.62 }),
          libraryPage: (q) => opts.knowledge.library.ground(q),
        }),
    };
    if (o.searxngUrl) t.web_search = (args, ctx) => webSearch(String(args.query ?? ''), { baseUrl: o.searxngUrl, signal: ctx.signal });
    if (o.browseUrl) t.browse_url = (args, ctx) => browseUrl(String(args.url ?? ''), { baseUrl: o.browseUrl, signal: ctx.signal });
    if (skills) t.read_skill = skills.tool();
    // Step 10: the shared memory and the association network, when they are set up. The runtime's
    // receipts cover the job's steps; a retain or a flygnn write also leaves its MEMORY receipt.
    const mem = opts.memory;
    if (mem?.hindsight())
      Object.assign(
        t,
        memoryToolHandlers({
          recall: (q, signal) => mem.hindsight()!.recall(q, { signal }),
          reflect: (q, signal) => mem.hindsight()!.reflect(q, { signal }),
          retain: async (item, signal) => void (await mem.retain(item, 'agent runtime', signal)),
        }),
      );
    if (mem?.flygnn()) Object.assign(t, flygnnToolHandlers({ call: (tool, args, signal) => mem.flygnnCall(tool, args, 'agent runtime', signal) }));
    Object.assign(t, mcpToolHandlers(mcp.config, mcp.tools));
    return t;
  };
  const schemas = () => [...AGENT_TOOL_SCHEMAS, READ_SKILL_SCHEMA, ...MEMORY_TOOL_SCHEMAS, ...FLYGNN_TOOL_SCHEMAS, ...mcpToolSchemas(mcp.tools)];

  // A job names a model route; its "digest" is the route's targets, so editing the route
  // after queueing stops the job instead of running it on something else.
  const models = async () => Object.fromEntries(opts.routes().map((r) => [r.name, digest(r.targets)]));

  const runtime = new Runtime({
    file: join(opts.dataDir, 'agents.db'),
    tools,
    plan: gatewayPlanner(opts.gateway, schemas),
    models,
    mcpReadOnly: () => Object.fromEntries(Object.entries(mcp.config.servers).map(([k, v]) => [k, v.readOnly ?? []])),
    receipt: (r) => opts.chain.append(r),
  });
  runtime.recover();

  return {
    runtime,
    skills,
    mcp,
    tools,
    async refreshMcp() {
      if (!o.mcpConfigFile) return;
      const loaded = await loadMcpConfig(o.mcpConfigFile);
      const found = await discoverMcp(loaded.config, { problems: loaded.problems });
      mcp.config = loaded.config;
      mcp.tools = found.tools;
      mcp.problems = found.problems;
    },
    close() {
      runtime.close();
    },
  };
}

export function buildAgentRoutes(a: AgentState, chain?: AnchoredChain): Route[] {
  const owner = (ctx: RouteContext) => ctx.principal!.name;
  const wrap = async <T>(fn: () => Promise<T> | T): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof RuntimeError) throw new HttpError(/not found/i.test(e.message) ? 404 : 400, e.message);
      throw e;
    }
  };
  return [
    {
      method: 'GET', path: '/api/agent/tools', access: 'owner', tag: 'agents',
      summary: 'The tools agents can use here, and the policy for each profile and mode',
      responses: { '200': 'tools with their rule per profile and mode; skills and MCP problems' },
      handler() {
        const known = new Set(Object.keys(a.tools()));
        const ro = Object.fromEntries(Object.entries(a.mcp.config.servers).map(([k, v]) => [k, v.readOnly ?? []]));
        const rules = [...known].sort().map((name) => ({
          name,
          rules: Object.fromEntries(PROFILES.map((p) => [p, Object.fromEntries(MODES.map((m) => [m, policy(p, m, name, {}, known, ro).rule]))])),
        }));
        return { body: { tools: rules, mcpProblems: a.mcp.problems } };
      },
    },
    {
      method: 'GET', path: '/api/agent/skills', access: 'owner', tag: 'agents',
      summary: 'Skills that passed the gate and are unchanged since',
      responses: { '200': 'skills (name, version, sha256)' },
      handler: () => ({ body: { skills: a.skills ? a.skills.list().map((s) => ({ name: s.name, description: s.description, sha256: s.sha256 })) : [] } }),
    },
    {
      method: 'GET', path: '/api/agent/projects', access: 'owner', tag: 'agents', summary: 'Your agent projects and their budgets',
      responses: { '200': 'projects' },
      handler: (ctx) => ({ body: { projects: a.runtime.projects(owner(ctx)) } }),
    },
    {
      method: 'POST', path: '/api/agent/projects', access: 'owner', tag: 'agents', summary: 'Start a project with an action budget',
      body: { type: 'object', additionalProperties: false, required: ['title'], properties: { title: { type: 'string', minLength: 1, maxLength: 120 }, budget: { type: 'integer', minimum: 1, maximum: 10000 } } },
      responses: { '200': 'The project id' },
      handler: (ctx) => wrap(() => {
        const b = ctx.body as { title: string; budget?: number };
        return { body: { id: a.runtime.createProject(owner(ctx), b.title, b.budget ?? 200) } };
      }),
    },
    {
      method: 'GET', path: '/api/agent/projects/:pid/jobs', access: 'owner', tag: 'agents', summary: 'Jobs in a project, newest first',
      responses: { '200': 'jobs with their steps', '404': 'No such project' },
      handler: (ctx) => wrap(() => ({ body: { jobs: a.runtime.jobs(owner(ctx), ctx.params.pid) } })),
    },
    {
      method: 'POST', path: '/api/agent/projects/:pid/jobs', access: 'owner', tag: 'agents',
      summary: 'Queue a job: a direct tool, or text for a model route to work through. key makes it idempotent.',
      body: {
        type: 'object', additionalProperties: false,
        properties: {
          text: { type: 'string', maxLength: 8000 },
          tool: { type: 'string', maxLength: 200 },
          args: { type: 'object' },
          profile: { enum: [...PROFILES] },
          mode: { enum: [...MODES] },
          model: { type: 'string', maxLength: 300 },
          key: { type: 'string', minLength: 1, maxLength: 128 },
        },
      },
      responses: { '200': 'The job id (the earlier one for a repeated key)', '400': 'Refused' },
      handler: (ctx) => wrap(async () => ({ body: { id: await a.runtime.submit(owner(ctx), { ...(ctx.body as object), project: ctx.params.pid }) } })),
    },
    {
      method: 'GET', path: '/api/agent/projects/:pid/jobs/:id', access: 'owner', tag: 'agents', summary: 'One job',
      responses: { '200': 'The job', '404': 'No such job' },
      handler: (ctx) => wrap(() => ({ body: a.runtime.job(owner(ctx), ctx.params.pid, ctx.params.id) })),
    },
    {
      method: 'GET', path: '/api/agent/projects/:pid/jobs/:id/receipts', access: 'owner', tag: 'agents',
      summary: "The job's receipts from the signed chain, checked as they are read (step 11: approvals show their receipts)",
      responses: { '200': 'verified, and the receipts that name this job, oldest first', '404': 'No such job' },
      handler: (ctx) => wrap(async () => {
        const job = a.runtime.job(owner(ctx), ctx.params.pid, ctx.params.id);
        if (!chain) return { body: { verified: false, receipts: [] } };
        let text = '';
        try {
          text = readFileSync(chain.log.file, 'utf8');
        } catch {
          text = '';
        }
        const v = await verifyLog(text, chain.signer.publicKey);
        const mark = `job ${job.id} `;
        return { body: { verified: v.ok, reason: v.reason ?? null, receipts: v.records.filter((r) => r.what.startsWith(mark)) } };
      }),
    },
    {
      method: 'POST', path: '/api/agent/projects/:pid/jobs/:id/decide', access: 'owner', tag: 'agents',
      summary: 'Approve or deny the action a job waits on. Only by the owner signed in, never by an agent token.',
      body: { type: 'object', additionalProperties: false, required: ['step', 'approve'], properties: { step: { type: 'string', maxLength: 64 }, approve: { type: 'boolean' } } },
      responses: { '200': 'The job after the decision', '400': 'Nothing matching waits' },
      handler: (ctx) => wrap(async () => {
        if (ctx.principal!.kind !== 'session') throw new HttpError(403, 'Decisions are made by the owner signed in.');
        const b = ctx.body as { step: string; approve: boolean };
        await a.runtime.decide(owner(ctx), ctx.params.pid, ctx.params.id, b.step, b.approve);
        return { body: a.runtime.job(owner(ctx), ctx.params.pid, ctx.params.id) };
      }),
    },
    {
      method: 'POST', path: '/api/agent/projects/:pid/jobs/:id/cancel', access: 'owner', tag: 'agents', summary: 'Stop a job',
      responses: { '200': 'The job after cancelling' },
      handler: (ctx) => wrap(async () => {
        await a.runtime.cancel(owner(ctx), ctx.params.pid, ctx.params.id);
        return { body: a.runtime.job(owner(ctx), ctx.params.pid, ctx.params.id) };
      }),
    },
  ];
}
