// The core server: one Node process with its own SQLite database, signed receipt chain and
// owner sign-in. It listens on 127.0.0.1 unless told otherwise, and refuses another address
// unless allowRemote is set.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import { mkdirSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import type Ajv2020Class from 'ajv/dist/2020.js';
import type { AppManifest } from '../../contracts/src/types.ts';
import { openDb, type Db } from './db.ts';
import { Lockout, ROLE_RANK, sessionPrincipal, tokenPrincipal, type Principal } from './auth.ts';
import { openAnchoredChain, type AnchoredChain } from './anchor.ts';
import { compile, match, HttpError, type CompiledRoute } from './http.ts';
import { buildRoutes, isLoopback } from './routes.ts';
import { loadFullCatalog, type Catalog } from './catalog.ts';
import { AppOps, type InstallerLink } from './apps.ts';
import { applyVerified } from './verified.ts';
import { Gateway, type IpClass } from '../../gateway/src/index.ts';
import { DbProviderStore, buildModelRoutes, loadRoutes } from './models.ts';
import { buildKnowledgeRoutes, createKnowledge, type KnowledgeOptions, type KnowledgeState } from './knowledge.ts';
import { buildAgentRoutes, createAgents, type AgentOptions, type AgentState } from './agents.ts';
import { buildMemoryRoutes, createMemory, type MemoryOptions, type MemoryState } from './memory.ts';
import { buildScottRoutes } from './scott.ts';
import { buildMachineRoutes, createMachineState, type MachineState } from './machine.ts';
import { buildImportRoutes, createImports, type ImportsState } from './imports.ts';
import { DEFAULT_PROFILE, resolveMachine, type Machine } from '../../machine/src/index.ts';
import { webHandler } from './web.ts';
import { buildLanRoutes, createLanState, type LanOptions, type LanState } from './lan.ts';
import { openApiDocument } from './openapi.ts';
import { hostAllowed, normaliseHostEntry } from './host.ts';

const Ajv2020 = createRequire(import.meta.url)('ajv/dist/2020.js') as typeof Ajv2020Class.default;

export const VERSION = '0.5.0';
export const MAX_BODY_BYTES = 64 * 1024;
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface CoreOptions {
  dataDir: string;
  catalogDir?: string;
  stacksDir?: string;
  /** How to reach the installer; without it the catalog is read-only. */
  installer?: InstallerLink | null;
  /** Host ports the box itself uses, for the install preflight. */
  reservedPorts?: number[];
  /** catalog/verified by default. */
  verifiedDir?: string;
  /** Public keys of the agent-exam-platform gates whose PASS this box accepts. */
  gateKeys?: string[];
  /** GitHub owners whose apps need a gate PASS (default: eyeoverthink). */
  ownRepoOwners?: string[];
  /** Folders of model providers (default: providers/ in the repo, then providers/ in the data folder). */
  providerDirs?: string[];
  /** For tests: how the gateway classes addresses. */
  gatewayClassify?: (ip: string) => IpClass;
  /** Where embeddings, the library and the maps come from (step 8). */
  knowledge?: KnowledgeOptions;
  /** Tools, MCP servers and skills for the agent runtime (step 9). */
  agents?: AgentOptions;
  /** Hindsight and flygnn (step 10). */
  memory?: MemoryOptions;
  /** This machine: profile and detected GPU (step 13). Default: the default profile and no GPU. */
  machine?: Machine;
  /** The built web shell (step 11). Default: packages/web/dist in the repo. */
  webDir?: string;
  host?: string;
  port?: number;
  /** Needed to listen on anything but loopback. */
  allowRemote?: boolean;
  /** Extra Host values ("box.lan:8380") the core answers, beside localhost, 127.0.0.1 and [::1] on its port. */
  allowedHosts?: string[];
  /** Step 16: a second, HTTPS-only listener for devices on the local network. Default: the machine profile's lan. */
  lan?: LanOptions;
  sessionTtlMs?: number;
  loginMaxFailures?: number;
  loginLockMs?: number;
  /** For tests. */
  clock?: () => number;
}

export interface CoreState {
  db: Db;
  chain: AnchoredChain;
  lockout: Lockout;
  /** The single apps (the 18 from Fraymus Ultimate's seeder). */
  catalog: AppManifest[];
  full: Catalog;
  apps: AppOps;
  gateway: Gateway;
  knowledge: KnowledgeState;
  agents: AgentState;
  memory: MemoryState;
  machine: MachineState;
  imports: ImportsState;
  lan: LanState;
  openapi: ReturnType<typeof openApiDocument>;
  opts: Required<Pick<CoreOptions, 'sessionTtlMs'>> & { version: string };
}

export interface Core {
  server: Server;
  /** The local-network listener (step 16), when lan is enabled. */
  lanServer: HttpsServer | null;
  routes: CompiledRoute[];
  state: CoreState;
  listen(): Promise<{ host: string; port: number; url: string; lanUrls: string[] }>;
  close(): Promise<void>;
}

const defaultCatalog = fileURLToPath(new URL('../../../catalog/apps', import.meta.url));
const defaultStacks = fileURLToPath(new URL('../../../catalog/stacks', import.meta.url));
const defaultVerified = fileURLToPath(new URL('../../../catalog/verified', import.meta.url));
const defaultProviders = fileURLToPath(new URL('../../../providers', import.meta.url));

export function assertBindAllowed(host: string, allowRemote: boolean) {
  const loop = host === 'localhost' || isLoopback(host) || host.startsWith('127.');
  if (!loop && !allowRemote) {
    throw new Error(`Refusing to listen on ${host}: the core only listens on this machine unless allowRemote is set (FRAYMUS_ALLOW_REMOTE=1).`);
  }
}

function readCookie(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=') || null;
  }
  return null;
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}) {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    ...headers,
  });
  res.end(text);
}

async function readBody(req: IncomingMessage, max = MAX_BODY_BYTES): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new HttpError(413, 'The request body is too large.');
    chunks.push(chunk as Buffer);
  }
  if (!size) return undefined;
  const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new HttpError(415, 'Send JSON (Content-Type: application/json).');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'The request body is not valid JSON.');
  }
}

export async function createCore(options: CoreOptions): Promise<Core> {
  const host = options.host ?? '127.0.0.1';
  assertBindAllowed(host, options.allowRemote ?? false);
  const allowedHosts = new Set<string>();
  for (const entry of options.allowedHosts ?? []) {
    const norm = normaliseHostEntry(entry);
    if (!norm) throw new Error(`Not a host:port for allowedHosts: ${JSON.stringify(entry)}`);
    allowedHosts.add(norm);
  }
  const clock = options.clock ?? Date.now;
  const dataDir = resolve(options.dataDir);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  chmodSync(dataDir, 0o700); // the database, key and receipts live here; nobody else on the machine reads them
  const db = openDb(join(dataDir, 'core.db'));
  const chain = await openAnchoredChain(dataDir, db);
  const full = loadFullCatalog(options.catalogDir ?? defaultCatalog, options.stacksDir ?? defaultStacks);
  const owners = options.ownRepoOwners ?? ['eyeoverthink'];
  const gateKeys = options.gateKeys ?? [];
  const verified = await applyVerified(full, db, { dir: options.verifiedDir ?? defaultVerified, gateKeys, owners });
  const state: CoreState = {
    db,
    chain,
    lockout: new Lockout(options.loginMaxFailures ?? 5, options.loginLockMs ?? 15 * 60_000),
    catalog: full.apps,
    full,
    apps: new AppOps({ db, chain, catalog: full, link: options.installer ?? null, clock, reservedPorts: options.reservedPorts, verified, owners, gateKeys }),
    gateway: new Gateway({
      dirs: options.providerDirs ?? [defaultProviders, join(dataDir, 'providers')],
      store: new DbProviderStore(db),
      routes: () => loadRoutes(db),
      classify: options.gatewayClassify,
    }),
    knowledge: null as unknown as KnowledgeState,
    agents: null as unknown as AgentState,
    memory: null as unknown as MemoryState,
    machine: null as unknown as MachineState,
    imports: null as unknown as ImportsState,
    lan: null as unknown as LanState,
    openapi: null as unknown as CoreState['openapi'],
    opts: { sessionTtlMs: options.sessionTtlMs ?? 12 * 60 * 60_000, version: VERSION },
  };
  state.knowledge = createKnowledge({ dataDir, apps: state.apps, gateway: state.gateway, chain, classify: options.gatewayClassify, options: options.knowledge });
  state.memory = createMemory({ apps: state.apps, chain, classify: options.gatewayClassify, options: options.memory });
  state.machine = createMachineState({
    machine: options.machine ?? resolveMachine(DEFAULT_PROFILE, { devices: [], nvidiaToolkit: null, rocm: false, amdGfx: null, wsl: false }),
    apps: state.apps,
    installerHealth: options.installer?.health ?? null,
    ollamaUrl: options.knowledge?.ollamaUrl,
    classify: options.gatewayClassify,
    fetch: options.knowledge?.fetch,
  });
  const lanOptions = options.lan ?? { ...(options.machine?.profile.lan ?? DEFAULT_PROFILE.lan) };
  state.lan = createLanState(dataDir, lanOptions, clock());
  state.imports = createImports({ db, chain, apps: state.apps, catalogIds: () => state.catalog.map((a) => a.id) });
  state.agents = createAgents({ dataDir, gateway: state.gateway, knowledge: state.knowledge, memory: state.memory, chain, routes: () => loadRoutes(db), options: options.agents });
  await state.agents.refreshMcp();
  const table = [...buildRoutes(state), ...buildModelRoutes(db, chain, state.gateway), ...buildKnowledgeRoutes(state.knowledge, chain), ...buildAgentRoutes(state.agents, chain), ...buildMemoryRoutes(state.memory), ...buildMachineRoutes(state.machine), ...buildImportRoutes(db, state.imports), ...buildScottRoutes(dataDir), ...buildLanRoutes(db, chain, state.lan)];
  state.openapi = openApiDocument(table, VERSION);
  const routes = table.map(compile);
  const web = webHandler(options.webDir ?? fileURLToPath(new URL('../../web/dist', import.meta.url)));
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const bodyCheck = new Map(routes.filter((r) => r.body).map((r) => [r, ajv.compile(r.body!)]));

  async function handle(req: IncomingMessage, res: ServerResponse, viaLan: boolean) {
    // Before anything else: refuse a Host that is not this machine (DNS rebinding), see host.ts.
    // The local-network listener answers only the names and addresses in its certificate.
    if (viaLan) {
      if (!hostAllowed(req.headers.host, -1, { allowed: state.lan.hosts() })) {
        throw new HttpError(403, 'This service only answers requests addressed to this machine.');
      }
    } else {
      const listening = server.address() as { port: number } | null;
      if (!hostAllowed(req.headers.host, listening?.port ?? options.port ?? 8380, { boundHost: host, allowed: allowedHosts })) {
        throw new HttpError(403, 'This service only answers requests addressed to this machine.');
      }
    }
    const now = clock();
    const url = new URL(req.url ?? '/', 'http://core.invalid');
    if (web.serve(req, res, url.pathname)) return;
    const { route, params, pathMatched } = match(routes, req.method ?? 'GET', url.pathname);
    if (!route) throw new HttpError(pathMatched ? 405 : 404, pathMatched ? 'Method not allowed.' : 'Not found.');

    // Who is calling: an agent token wins over a cookie, so a token request never needs CSRF.
    let principal: Principal | null = null;
    const auth = req.headers.authorization ?? '';
    if (auth.startsWith('Bearer ')) {
      principal = tokenPrincipal(db, auth.slice(7).trim());
      if (!principal) throw new HttpError(401, 'That token is not valid.');
    } else {
      const cookie = readCookie(req, 'fu_session');
      if (cookie) principal = sessionPrincipal(db, cookie, now);
    }

    if (route.access !== 'public') {
      if (!principal) throw new HttpError(401, 'Sign in first.');
      if (ROLE_RANK[principal.role] < ROLE_RANK[route.access]) throw new HttpError(403, 'Your account may not do that.');
      if (principal.kind === 'session' && UNSAFE.has(route.method)) {
        const origin = req.headers.origin;
        if (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) {
          throw new HttpError(403, 'Request came from another site.');
        }
        if (req.headers['x-csrf-token'] !== principal.csrf) throw new HttpError(403, 'Missing or wrong X-CSRF-Token.');
      }
    }

    const body = UNSAFE.has(route.method) ? await readBody(req, route.maxBody) : undefined;
    const check = bodyCheck.get(route);
    if (check && !check(body ?? {})) {
      throw new HttpError(400, `Invalid request: ${(check.errors ?? []).map((e) => `${e.instancePath || 'body'} ${e.message}`).join('; ')}`);
    }
    const result = await route.handler({
      req, res, params, query: url.searchParams, body, principal, now,
      remoteAddress: req.socket.remoteAddress ?? '',
    });
    if (result.handled || res.headersSent) {
      if (!res.headersSent) send(res, 500, { error: 'Something went wrong on the server.' });
      return;
    }
    send(res, result.status ?? 200, result.body, result.headers);
  }

  const respond = (viaLan: boolean) => (req: IncomingMessage, res: ServerResponse) => {
    handle(req, res, viaLan).catch((e) => {
      // A body cut off part way leaves the connection unusable, so close it.
      if (e instanceof HttpError) send(res, e.status, { error: e.message }, e.status === 413 ? { connection: 'close' } : {});
      else {
        console.error(e);
        send(res, 500, { error: 'Something went wrong on the server. The details are in its log.' });
      }
    });
  };
  const server = createServer(respond(false));
  server.requestTimeout = 30_000;
  let lanServer: HttpsServer | null = null;
  let renewTimer: ReturnType<typeof setInterval> | null = null;
  if (state.lan.certs) {
    lanServer = createHttpsServer({ key: state.lan.certs.key, cert: state.lan.certs.cert, minVersion: 'TLSv1.2' }, respond(true));
    lanServer.requestTimeout = 30_000;
    // A new address from the router or a certificate near its end: a new certificate, without a restart.
    renewTimer = setInterval(() => {
      try {
        if (state.lan.refresh(clock()) && state.lan.certs) lanServer!.setSecureContext({ key: state.lan.certs.key, cert: state.lan.certs.cert, minVersion: 'TLSv1.2' });
      } catch (e) {
        console.error(`Could not renew the local-network certificate: ${(e as Error).message}`);
      }
    }, 6 * 60 * 60_000);
    renewTimer.unref();
  }

  return {
    server,
    lanServer,
    routes,
    state,
    async listen() {
      const main = await new Promise<{ host: string; port: number; url: string }>((ok, fail) => {
        server.once('error', fail);
        server.listen(options.port ?? 8380, host, () => {
          const a = server.address() as { address: string; port: number };
          ok({ host: a.address, port: a.port, url: `http://${a.address.includes(':') ? `[${a.address}]` : a.address}:${a.port}` });
        });
      });
      if (lanServer) {
        await new Promise<void>((ok, fail) => {
          lanServer!.once('error', fail);
          lanServer!.listen(state.lan.options.port, state.lan.options.host ?? '0.0.0.0', () => {
            state.lan.port = (lanServer!.address() as { port: number }).port;
            ok();
          });
        });
      }
      return { ...main, lanUrls: [...state.lan.hosts()].map((h) => `https://${h}`) };
    },
    close() {
      return new Promise((ok) => {
        if (renewTimer) clearInterval(renewTimer);
        if (lanServer) {
          lanServer.close();
          lanServer.closeAllConnections();
        }
        server.close(() => {
          state.agents.close();
          state.knowledge.close();
          db.close();
          ok();
        });
        server.closeAllConnections();
      });
    },
  };
}
