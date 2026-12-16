// The core's routes: sign-in, users, agent tokens and the receipt chain (step 3), and the app
// catalog with install, start, stop, update and rollback through the installer (step 5).

import { readFileSync } from 'node:fs';
import { verifyLog } from '../../receipts/src/index.ts';
import {
  MIN_PASSWORD_LENGTH, createSession, deviceLabel, dummyPasswordHash, hashPassword, newToken, sha256, verifyPassword, type UserRow,
} from './auth.ts';
import { HttpError, type Route, type RouteContext } from './http.ts';
import type { Job } from './apps.ts';
import type { AppManifest } from '../../contracts/src/types.ts';
import type { CoreState } from './server.ts';

const credentials = {
  type: 'object',
  additionalProperties: false,
  required: ['username', 'password'],
  properties: {
    username: { type: 'string', pattern: '^[A-Za-z0-9_.-]{3,40}$' },
    password: { type: 'string', minLength: 1, maxLength: 1024 },
  },
};

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
export const isLoopback = (addr: string) => LOOPBACK.has(addr);


export function sessionCookie(token: string, maxAgeSec: number, secure: boolean) {
  return [`fu_session=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSec}`, ...(secure ? ['Secure'] : [])].join('; ');
}

export function isSecure(ctx: RouteContext) {
  return 'encrypted' in ctx.req.socket && Boolean((ctx.req.socket as { encrypted?: boolean }).encrypted);
}

function body<T>(ctx: RouteContext) {
  return ctx.body as T;
}

const forceBody = { type: 'object', additionalProperties: false, properties: { force: { type: 'boolean', description: "Accept the safety check's warnings (never its blocks)." } } };

/** A started job: 202 and where to follow it. */
function job(j: Job) {
  return { status: 202, headers: { location: `/api/jobs/${j.id}` }, body: j };
}

export function buildRoutes(state: CoreState): Route[] {
  const { db, chain, lockout, opts, catalog } = state;
  const userCount = () => (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;

  return [
    {
      method: 'GET', path: '/api/health', access: 'public', tag: 'system', summary: 'Is the core running',
      responses: { '200': 'Running' },
      handler: () => ({ body: { ok: true, version: opts.version } }),
    },
    {
      method: 'GET', path: '/api/setup', access: 'public', tag: 'access', summary: 'Whether the owner account still has to be made',
      responses: { '200': 'needsSetup is true until the owner exists' },
      handler: () => ({ body: { needsSetup: userCount() === 0 } }),
    },
    {
      method: 'POST', path: '/api/setup', access: 'public', tag: 'access',
      summary: 'Make the owner account. Works once, and only from this machine.',
      body: credentials,
      responses: { '201': 'Owner made and signed in', '400': 'Password too short', '403': 'Not from this machine', '409': 'Owner already exists' },
      async handler(ctx) {
        if (!isLoopback(ctx.remoteAddress)) throw new HttpError(403, 'The owner account can only be made from this machine.');
        const { username, password } = body<{ username: string; password: string }>(ctx);
        if (password.length < MIN_PASSWORD_LENGTH) throw new HttpError(400, `The password needs at least ${MIN_PASSWORD_LENGTH} characters.`);
        const hash = await hashPassword(password);
        db.exec('BEGIN IMMEDIATE');
        let userId: number;
        try {
          if (userCount() !== 0) throw new HttpError(409, 'The owner account already exists.');
          userId = Number(db.prepare("INSERT INTO users (username, role, password_hash, created_at) VALUES (?, 'owner', ?, ?)").run(username, hash, ctx.now).lastInsertRowid);
          db.exec('COMMIT');
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
        await chain.append({ type: 'ACCESS', what: `owner account ${username} made`, who: username });
        const s = createSession(db, userId, opts.sessionTtlMs, ctx.now, { label: deviceLabel(ctx.req.headers['user-agent']), via: isSecure(ctx) ? 'lan' : 'local' });
        return {
          status: 201,
          headers: { 'set-cookie': sessionCookie(s.token, Math.floor(opts.sessionTtlMs / 1000), isSecure(ctx)) },
          body: { username, role: 'owner', csrf: s.csrf },
        };
      },
    },
    {
      method: 'POST', path: '/api/login', access: 'public', tag: 'access', summary: 'Sign in',
      body: credentials,
      responses: { '200': 'Signed in; the session cookie is set and the CSRF token returned', '401': 'Wrong name or password', '429': 'Too many failed tries' },
      async handler(ctx) {
        const { username, password } = body<{ username: string; password: string }>(ctx);
        const until = lockout.lockedUntil(username, ctx.remoteAddress, ctx.now);
        if (until) throw new HttpError(429, 'Too many failed sign-ins. Try again later.');
        const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as UserRow | undefined;
        const ok = await verifyPassword(password, user?.password_hash ?? (await dummyPasswordHash()));
        if (!user || !ok) {
          const locked = lockout.fail(username, ctx.remoteAddress, ctx.now);
          if (locked) await chain.append({ type: 'ACCESS', what: `sign-in locked for ${username} after repeated failures`, who: ctx.remoteAddress });
          throw new HttpError(401, 'Wrong name or password.');
        }
        lockout.succeed(username, ctx.remoteAddress);
        const s = createSession(db, user.id, opts.sessionTtlMs, ctx.now, { label: deviceLabel(ctx.req.headers['user-agent']), via: isSecure(ctx) ? 'lan' : 'local' });
        await chain.append({ type: 'ACCESS', what: `${user.username} signed in`, who: user.username });
        return {
          headers: { 'set-cookie': sessionCookie(s.token, Math.floor(opts.sessionTtlMs / 1000), isSecure(ctx)) },
          body: { username: user.username, role: user.role, csrf: s.csrf },
        };
      },
    },
    {
      method: 'POST', path: '/api/logout', access: 'guest', tag: 'access', summary: 'Sign out of this session',
      responses: { '200': 'Signed out' },
      async handler(ctx) {
        if (ctx.principal?.sessionHash) {
          db.prepare('DELETE FROM sessions WHERE token_sha256 = ?').run(ctx.principal.sessionHash);
          await chain.append({ type: 'ACCESS', what: `${ctx.principal.name} signed out`, who: ctx.principal.name });
        }
        return { headers: { 'set-cookie': sessionCookie('', 0, isSecure(ctx)) }, body: { ok: true } };
      },
    },
    {
      method: 'GET', path: '/api/me', access: 'guest', tag: 'access', summary: 'Who is calling',
      responses: { '200': 'Name, role and, for a session, its CSRF token' },
      handler: (ctx) => ({ body: { name: ctx.principal!.name, role: ctx.principal!.role, csrf: ctx.principal!.csrf ?? null } }),
    },
    {
      method: 'GET', path: '/api/users', access: 'owner', tag: 'access', summary: 'List accounts',
      responses: { '200': 'Accounts, without passwords' },
      handler: () => ({ body: db.prepare('SELECT id, username, role, created_at FROM users ORDER BY id').all() }),
    },
    {
      method: 'POST', path: '/api/users', access: 'owner', tag: 'access', summary: 'Add a guest account (read-only access)',
      body: credentials,
      responses: { '201': 'Guest added', '400': 'Password too short', '409': 'Name taken' },
      async handler(ctx) {
        const { username, password } = body<{ username: string; password: string }>(ctx);
        if (password.length < MIN_PASSWORD_LENGTH) throw new HttpError(400, `The password needs at least ${MIN_PASSWORD_LENGTH} characters.`);
        if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new HttpError(409, 'That name is taken.');
        const id = Number(
          db.prepare("INSERT INTO users (username, role, password_hash, created_at) VALUES (?, 'guest', ?, ?)").run(username, await hashPassword(password), ctx.now).lastInsertRowid,
        );
        await chain.append({ type: 'ACCESS', what: `guest account ${username} added`, who: ctx.principal!.name });
        return { status: 201, body: { id, username, role: 'guest' } };
      },
    },
    {
      method: 'GET', path: '/api/tokens', access: 'owner', tag: 'access', summary: 'List agent tokens',
      responses: { '200': 'Tokens, without their secret' },
      handler: () => ({ body: db.prepare('SELECT id, name, role, created_at, revoked_at FROM api_tokens ORDER BY id').all() }),
    },
    {
      method: 'POST', path: '/api/tokens', access: 'owner', tag: 'access', summary: 'Make an agent token. The secret is shown once.',
      body: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string', pattern: '^[A-Za-z0-9 _.-]{1,60}$' } } },
      responses: { '201': 'Token made' },
      async handler(ctx) {
        const { name } = body<{ name: string }>(ctx);
        const token = `fut_${newToken()}`;
        const id = Number(
          db.prepare("INSERT INTO api_tokens (name, token_sha256, role, created_by, created_at) VALUES (?, ?, 'agent', ?, ?)").run(name, sha256(token), ctx.principal!.userId, ctx.now).lastInsertRowid,
        );
        await chain.append({ type: 'ACCESS', what: `agent token ${id} (${name}) made`, who: ctx.principal!.name });
        return { status: 201, body: { id, name, role: 'agent', token } };
      },
    },
    {
      method: 'DELETE', path: '/api/tokens/:id', access: 'owner', tag: 'access', summary: 'Revoke an agent token',
      responses: { '200': 'Revoked', '404': 'No such token' },
      async handler(ctx) {
        const id = Number(ctx.params.id);
        const r = db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(ctx.now, Number.isInteger(id) ? id : -1);
        if (!r.changes) throw new HttpError(404, 'No such token.');
        await chain.append({ type: 'ACCESS', what: `agent token ${id} revoked`, who: ctx.principal!.name });
        return { body: { ok: true } };
      },
    },
    {
      method: 'GET', path: '/api/apps', access: 'guest', tag: 'apps', summary: 'The app catalog',
      responses: { '200': 'fraymus-app/1 manifests' },
      handler: () => ({ body: catalog }),
    },
    {
      method: 'GET', path: '/api/apps/:id', access: 'guest', tag: 'apps', summary: 'One app from the catalog',
      responses: { '200': 'A fraymus-app/1 manifest', '404': 'No such app' },
      handler(ctx) {
        const app = catalog.find((a) => a.id === ctx.params.id);
        if (!app) throw new HttpError(404, 'No such app.');
        return { body: app };
      },
    },
    {
      method: 'GET', path: '/api/installed', access: 'guest', tag: 'apps', summary: 'Installed apps: image, running or stopped, earlier version, and whether the catalog has a newer one',
      responses: { '200': 'One entry per installed app' },
      handler: () => ({ body: state.apps.listInstalled() }),
    },
    {
      method: 'GET', path: '/api/apps/:id/preflight', access: 'owner', tag: 'apps',
      summary: 'What installing would do: apps installed first, the safety check, missing secrets',
      responses: { '200': 'One entry per app the install would add', '404': 'No such app', '409': 'Already installed' },
      handler: (ctx) => ({ body: state.apps.preflight(ctx.params.id) }),
    },
    {
      method: 'POST', path: '/api/apps/:id/install', access: 'owner', tag: 'apps',
      summary: 'Install an app, and first any app it depends on. Runs as a job.',
      body: forceBody,
      responses: { '202': 'Job started', '404': 'No such app', '409': 'Already installed, busy, or a secret is not set', '503': 'No installer' },
      handler: (ctx) => job(state.apps.install(ctx.params.id, body<{ force?: boolean }>(ctx)?.force ?? false, ctx.principal!.name)),
    },
    {
      method: 'POST', path: '/api/apps/:id/update', access: 'owner', tag: 'apps',
      summary: "Update to the catalog's version, or to another tag of the same image. Rolls back by itself if the new one doesn't stay up.",
      body: {
        type: 'object', additionalProperties: false,
        properties: { tag: { type: 'string', maxLength: 128 }, force: { type: 'boolean' } },
      },
      responses: { '202': 'Job started', '400': 'Bad tag', '409': 'Not installed, already on that version, or busy', '503': 'No installer' },
      handler: (ctx) => job(state.apps.update(ctx.params.id, body<{ tag?: string; force?: boolean }>(ctx) ?? {}, ctx.principal!.name)),
    },
    {
      method: 'POST', path: '/api/apps/:id/rollback', access: 'owner', tag: 'apps', summary: 'Go back to the version before the last update',
      responses: { '202': 'Job started', '409': 'Not installed, nothing to roll back to, or busy', '503': 'No installer' },
      handler: (ctx) => job(state.apps.rollback(ctx.params.id, ctx.principal!.name)),
    },
    ...(['start', 'stop', 'uninstall'] as const).map((action) => ({
      method: 'POST' as const, path: `/api/apps/:id/${action}`, access: 'owner' as const, tag: 'apps',
      summary: action === 'uninstall' ? "Uninstall an app. Its data folder stays." : `${action[0].toUpperCase()}${action.slice(1)} an installed app`,
      responses: { '202': 'Job started', '409': action === 'uninstall' ? 'Not installed, busy, or another app depends on it' : 'Not installed, or busy', '503': 'No installer' },
      handler: (ctx: RouteContext) => job(state.apps.simple(action, ctx.params.id, ctx.principal!.name)),
    })),
    {
      method: 'GET', path: '/api/stacks', access: 'guest', tag: 'apps', summary: 'Stacks: sets of apps installed together',
      responses: { '200': 'fraymus-stack/1 documents' },
      handler: () => ({ body: state.full.stacks }),
    },
    {
      method: 'POST', path: '/api/stacks/:id/install', access: 'owner', tag: 'apps', summary: "Install every member of a stack that isn't installed yet, in order",
      body: forceBody,
      responses: { '202': 'Job started', '404': 'No such stack', '409': 'All installed, busy, or a secret is not set', '503': 'No installer' },
      handler: (ctx) => job(state.apps.installStack(ctx.params.id, body<{ force?: boolean }>(ctx)?.force ?? false, ctx.principal!.name)),
    },
    {
      method: 'GET', path: '/api/verified', access: 'guest', tag: 'apps',
      summary: 'Apps from your own repos: whether each has a signed PASS from the agent-exam-platform gate for its exact manifest',
      responses: { '200': 'One entry per app from your repos' },
      handler: () => ({ body: state.apps.listVerified() }),
    },
    {
      method: 'POST', path: '/api/verified', access: 'owner', tag: 'apps',
      summary: 'Add an app from your repos with its gate pass. The image must be pinned by digest and the pass signed for this exact manifest.',
      body: {
        type: 'object', additionalProperties: false, required: ['manifest', 'gatePass'],
        properties: { manifest: { type: 'object' }, gatePass: { type: 'string', maxLength: 16384 } },
      },
      responses: { '201': 'Admitted to the catalog', '422': 'Refused, with the reason' },
      async handler(ctx) {
        const { manifest, gatePass } = body<{ manifest: AppManifest; gatePass: string }>(ctx);
        return { status: 201, body: await state.apps.addVerified(manifest, gatePass.replace(/\n$/, ''), ctx.principal!.name) };
      },
    },
    {
      method: 'GET', path: '/api/jobs', access: 'owner', tag: 'apps', summary: 'Recent jobs, newest first',
      responses: { '200': 'Up to 50 jobs' },
      handler: () => ({ body: state.apps.recentJobs() }),
    },
    {
      method: 'GET', path: '/api/jobs/:id', access: 'owner', tag: 'apps', summary: 'One job: its state and each plan the installer carried out',
      responses: { '200': 'The job', '404': 'No such job' },
      handler(ctx) {
        const j = state.apps.job(ctx.params.id);
        if (!j) throw new HttpError(404, 'No such job.');
        return { body: j };
      },
    },
    {
      method: 'GET', path: '/api/secrets', access: 'owner', tag: 'apps', summary: 'Secrets the catalog declares and whether each is set. Never the values.',
      responses: { '200': 'scope, name, generate, optional, usedBy, set' },
      handler: () => ({ body: state.apps.listSecrets() }),
    },
    {
      method: 'PUT', path: '/api/secrets/:scope/:name', access: 'owner', tag: 'apps', summary: 'Set a secret an app needs (a stack shares one per scope)',
      body: { type: 'object', additionalProperties: false, required: ['value'], properties: { value: { type: 'string', minLength: 1, maxLength: 4096 } } },
      responses: { '200': 'Set', '404': 'No app declares that secret' },
      async handler(ctx) {
        await state.apps.setSecret(ctx.params.scope, ctx.params.name, body<{ value: string }>(ctx).value, ctx.principal!.name);
        return { body: { ok: true } };
      },
    },
    {
      method: 'GET', path: '/api/receipts/head', access: 'agent', tag: 'receipts', summary: 'The newest receipt and the key that signs the chain',
      responses: { '200': 'seq, hash, public key and key id' },
      handler: () => ({ body: { head: chain.head(), publicKey: chain.signer.publicKey, keyId: chain.signer.keyId } }),
    },
    {
      method: 'GET', path: '/api/receipts', access: 'owner', tag: 'receipts', summary: 'Receipts, oldest first, checked as they are read',
      responses: { '200': 'Up to `limit` receipts after `after`, and whether the whole chain verifies' },
      async handler(ctx) {
        const after = Number(ctx.query.get('after') ?? 0);
        const limit = Math.min(Math.max(Number(ctx.query.get('limit') ?? 100), 1), 1000);
        let text = '';
        try {
          text = readFileSync(chain.log.file, 'utf8');
        } catch {
          text = '';
        }
        const v = await verifyLog(text, chain.signer.publicKey);
        return { body: { verified: v.ok, reason: v.reason ?? null, count: v.records.length, receipts: v.records.filter((r) => r.seq > after).slice(0, limit) } };
      },
    },
    {
      method: 'GET', path: '/api/openapi.json', access: 'guest', tag: 'system', summary: 'This API document',
      responses: { '200': 'OpenAPI 3.1' },
      handler: () => ({ body: state.openapi }),
    },
  ];
}
