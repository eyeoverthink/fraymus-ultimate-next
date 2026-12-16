// The Scott OS workspace's server face inside the core (step 11, first part).
//
// Scott OS (eyeoverthink/Scott-OS-v1) is the agent workspace the web shell shows: Intent, Canvas
// and Proof, review cards with Approve, Edit and Roll back, and a signed, hash-chained timeline.
// Its vendored server (`mountScottOS`, the same files Agent Factory runs) is mounted here on
// /api/scott/projects/:id/scott/*, behind the core's own owner sign-in, CSRF check and Host check,
// so it no longer needs its loopback-only rule: the core already refuses everyone else. Each
// project keeps its own ledger, state and key in <data>/scott-os/<project id>/.

import { join } from 'node:path';
import type { ServerResponse } from 'node:http';
import type { Route, RouteContext } from './http.ts';
import { mountScottOS, projectHosts, type ScottHandler, type ScottRes } from '../vendor/scott-os/scott-os-server.mjs';

export const SCOTT_PREFIX = '/api/scott/projects/:id/scott';

function wrap(raw: ServerResponse): ScottRes {
  const res: ScottRes = {
    locals: {},
    get statusCode() {
      return raw.statusCode;
    },
    status(code) {
      raw.statusCode = code;
      return res;
    },
    json(body) {
      if (raw.headersSent) return;
      raw.setHeader('Content-Type', 'application/json; charset=utf-8');
      raw.end(JSON.stringify(body));
    },
    sendStatus(code) {
      if (raw.headersSent) return;
      raw.statusCode = code;
      raw.setHeader('Content-Type', 'text/plain; charset=utf-8');
      raw.end(code === 403 ? 'Forbidden' : code === 500 ? 'Server error' : String(code));
    },
    set(headers) {
      for (const [k, v] of Object.entries(headers)) raw.setHeader(k, v);
    },
    write(chunk) {
      return raw.write(chunk);
    },
    flushHeaders() {
      raw.flushHeaders();
    },
    on(event, fn) {
      raw.on(event, fn);
    },
  };
  return res;
}

const SUMMARIES: Record<string, string> = {
  'GET workspace': 'The project\'s workspace: intent, line, brains, watchers, review cards',
  'GET timeline': 'Signed records newest first (?after=<seq> for newer ones), and what is held',
  'GET verify': 'Checks the ledger file itself: hashes, links and signatures',
  'GET cast': 'Agents, profession cards and brains',
  'GET events': 'Live updates (text/event-stream)',
  'POST decide': 'Approve, Edit or Roll back a review card ({cardId, decision})',
  'POST intent': 'Set the intent ({text}); a signed INTENT record',
  'POST level': 'The approval dial ({level}: always, risk or auto)',
  'POST branch': 'Branch from a record ({seq})',
  'POST swap': 'Swap an agent\'s profession card ({agentId, professionId})',
  'POST folder': 'Open an agent\'s folder ({agentId})',
};

export function buildScottRoutes(dataDir: string): Route[] {
  const handlers: Array<{ method: 'GET' | 'POST'; path: string; handler: ScottHandler }> = [];
  mountScottOS(
    {
      get: (path, handler) => handlers.push({ method: 'GET', path, handler }),
      post: (path, handler) => handlers.push({ method: 'POST', path, handler }),
    },
    { host: projectHosts(join(dataDir, 'scott-os'), { seed: 'sample' }), isLocal: () => true },
  );
  return handlers.map(({ method, path, handler }) => {
    const name = path.replace('/scott/', '');
    return {
      method,
      path: `${SCOTT_PREFIX}/${name}`,
      access: 'owner',
      tag: 'scott-os',
      summary: SUMMARIES[`${method} ${name}`] ?? name,
      ...(method === 'POST' ? { body: { type: 'object' } } : {}),
      responses: { '200': 'As Scott OS answers', '400': 'Refused, with the reason', '403': 'Missing the x-scott-os header', '404': 'The project could not be opened' },
      async handler(ctx: RouteContext) {
        const req = ctx.req;
        // The core's own headers, since Scott OS writes the response itself
        ctx.res.setHeader('X-Content-Type-Options', 'nosniff');
        ctx.res.setHeader('X-Frame-Options', 'DENY');
        ctx.res.setHeader('Referrer-Policy', 'no-referrer');
        ctx.res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
        await handler(
          {
            params: { id: ctx.params.id },
            query: Object.fromEntries(ctx.query),
            body: ctx.body ?? {},
            headers: req.headers,
            socket: req.socket,
            on: (event, fn) => void req.on(event, fn),
          },
          wrap(ctx.res),
        );
        return { handled: true };
      },
    } satisfies Route;
  });
}
