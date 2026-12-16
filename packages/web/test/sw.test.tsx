// The service worker (step 16) in a stand-in worker scope: it keeps the built shell, never your data.
import { describe, expect, it } from 'vitest';
import { serviceWorker } from '../src/sw-build.ts';

const vm = process.getBuiltinModule('node:vm');

const FILES = [
  { path: '/', sha256: 'a' },
  { path: '/chat', sha256: 'b' },
  { path: '/assets/index-123.js', sha256: 'c' },
  { path: '/manifest.webmanifest', sha256: 'd' },
  { path: '/icons/icon-192.png', sha256: 'e' },
];
const PAGES = ['/', '/chat', '/apps'];

function load(source: string, net: { online: boolean }) {
  const stores = new Map<string, Map<string, string>>([['fraymus-shell-old', new Map()], ['someone-else', new Map()]]);
  const listeners: Record<string, (e: any) => void> = {};
  const fetched: string[] = [];
  const respond = (body: string) => ({ body, ok: true });
  type Answer = { body: string; ok: boolean };
  const store = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name)!;
    return {
      addAll: async (reqs: Array<{ url: string }>) => reqs.forEach((r) => m.set(r.url, `cached ${r.url}`)),
      match: async (key: string) => (m.has(key) ? respond(m.get(key)!) : undefined),
    };
  };
  const self: any = {
    location: { origin: 'https://box.local:8443' },
    addEventListener: (t: string, fn: (e: any) => void) => (listeners[t] = fn),
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };
  const ctx = vm.createContext({
    self,
    URL,
    Set,
    Promise,
    Request: class {
      url: string;
      constructor(url: string, public init: unknown) {
        this.url = url;
      }
    },
    caches: {
      open: async (n: string) => store(n),
      keys: async () => [...stores.keys()],
      delete: async (n: string) => stores.delete(n),
    },
    fetch: async (req: { url: string }) => {
      fetched.push(req.url);
      if (!net.online) throw new TypeError('offline');
      return respond(`network ${req.url}`);
    },
  });
  vm.runInContext(source, ctx);
  const run = async (type: string, e: any) => {
    const waits: Promise<unknown>[] = [];
    let response: Promise<any> | null = null;
    listeners[type]({ ...e, waitUntil: (p: Promise<unknown>) => waits.push(p), respondWith: (p: Promise<any>) => (response = p) });
    await Promise.all(waits);
    return (response ? await response : null) as Answer | null;
  };
  const get = (url: string, mode = 'no-cors', method = 'GET') => run('fetch', { request: { url: `https://box.local:8443${url}`, method, mode } });
  return { stores, run, get, fetched };
}

describe('service worker', () => {
  const source = serviceWorker(FILES, PAGES);

  it('keeps the built shell on install, and drops an older shell (and only that) on activate', async () => {
    const sw = load(source, { online: true });
    await sw.run('install', {});
    const shell = [...sw.stores.keys()].find((k) => k.startsWith('fraymus-shell-') && k !== 'fraymus-shell-old')!;
    expect([...sw.stores.get(shell)!.keys()].sort()).toEqual(FILES.map((f) => f.path).sort());
    await sw.run('activate', {});
    expect([...sw.stores.keys()].sort()).toEqual([shell, 'someone-else'].sort());
  });

  it('never answers for the API, the model endpoint, the CA download, changes or other sites', async () => {
    const sw = load(source, { online: true });
    await sw.run('install', {});
    for (const url of ['/api/me', '/api/chats/3/messages', '/v1/chat/completions', '/fraymus-ca.crt']) expect(await sw.get(url)).toBeNull();
    expect(await sw.get('/chat', 'navigate', 'POST')).toBeNull();
    expect(await sw.run('fetch', { request: { url: 'https://cdn.example/x.js', method: 'GET', mode: 'no-cors' } })).toBeNull();
  });

  it('pages come from the box when it answers and from the kept shell when it does not', async () => {
    const net = { online: true };
    const sw = load(source, net);
    await sw.run('install', {});
    expect((await sw.get('/chat', 'navigate'))?.body).toBe('network https://box.local:8443/chat');
    net.online = false;
    expect((await sw.get('/chat/', 'navigate'))?.body).toBe('cached /chat');
    expect((await sw.get('/no/such/page', 'navigate'))?.body).toBe('cached /');
    // Built files are served from the kept shell.
    expect((await sw.get('/assets/index-123.js'))?.body).toBe('cached /assets/index-123.js');
  });

  it('a new build is a new version; nothing under /api/ can ever be listed', () => {
    expect(serviceWorker([...FILES, { path: '/icons/new.png', sha256: 'f' }], PAGES)).not.toBe(source);
    expect(serviceWorker([...FILES].reverse(), PAGES)).toBe(source);
    expect(() => serviceWorker([{ path: '/api/me', sha256: 'x' }], PAGES)).toThrow(/never be cached/);
  });
});
