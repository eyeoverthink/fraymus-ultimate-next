// The smallest HTTP layer the core needs: a route table that is also the API document.
// Each route says who may call it; the server enforces that before the handler runs, and the
// OpenAPI document is generated from the same table, so the two can't drift apart.

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Principal, Role } from './auth.ts';

export type Access = 'public' | Role;
export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface RouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  principal: Principal | null;
  remoteAddress: string;
  now: number;
}

export interface RouteResult {
  /** The handler wrote the response itself (Scott OS's routes, live updates). */
  handled?: boolean;
  status?: number;
  body?: unknown;
  headers?: Record<string, string | string[]>;
}

export interface Route {
  method: Method;
  path: string;
  access: Access;
  tag: string;
  summary: string;
  /** JSON Schema for the request body; requests are checked against it before the handler runs. */
  body?: Record<string, unknown>;
  /** Largest request body in bytes (default 64 KB). */
  maxBody?: number;
  /** Responses for the API document (status -> description). */
  responses: Record<string, string>;
  handler(ctx: RouteContext): Promise<RouteResult> | RouteResult;
}

export interface CompiledRoute extends Route {
  pattern: RegExp;
  paramNames: string[];
}

export function compile(route: Route): CompiledRoute {
  const paramNames: string[] = [];
  const source = route.path
    .split('/')
    .map((seg) => {
      if (seg.startsWith(':')) {
        paramNames.push(seg.slice(1));
        return '([^/]+)';
      }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { ...route, pattern: new RegExp(`^${source}$`), paramNames };
}

export function match(routes: CompiledRoute[], method: string, path: string) {
  let pathMatched = false;
  for (const r of routes) {
    const m = r.pattern.exec(path);
    if (!m) continue;
    pathMatched = true;
    if (r.method !== method) continue;
    const params: Record<string, string> = {};
    r.paramNames.forEach((n, i) => (params[n] = decodeURIComponent(m[i + 1])));
    return { route: r, params, pathMatched };
  }
  return { route: null, params: {}, pathMatched };
}
