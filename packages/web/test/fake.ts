// A stand-in for the core's API: routes by method and path, records every call.
import { setCsrf, setFetch } from '../src/api.ts';

export type Call = { method: string; path: string; body: any; headers: Record<string, string> };
type Handler = ((body: any, path: string) => unknown) | object;

export function fakeCore(routes: Record<string, Handler>, opts: { signedIn?: boolean } = {}) {
  const calls: Call[] = [];
  let signedIn = opts.signedIn ?? true;
  setCsrf(null);
  setFetch((async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = String(input);
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body, headers: (init.headers as Record<string, string>) ?? {} });
    const reply = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (method === 'GET' && path === '/api/me') return signedIn ? reply(200, { name: 'vaughn', role: 'owner', csrf: 'csrf-1' }) : reply(401, { error: 'Sign in first.' });
    if (method === 'GET' && path === '/api/setup') return reply(200, { needsSetup: false });
    if (method === 'POST' && path === '/api/login') {
      signedIn = true;
      return reply(200, { username: body.username, role: 'owner', csrf: 'csrf-1' });
    }
    const key = `${method} ${path.split('?')[0]}`;
    const h = routes[key] ?? Object.entries(routes).find(([k]) => new RegExp(`^${k.replace(/:[a-z]+/g, '[^/]+')}$`).test(key))?.[1];
    if (!h) return reply(404, { error: `no fake for ${key}` });
    const out = (typeof h === "function" ? h(body, path) : h) as any;
    return out && typeof out === 'object' && 'status' in out && 'body' in out ? reply(out.status, out.body) : reply(200, out);
  }) as typeof fetch);
  return { calls };
}
