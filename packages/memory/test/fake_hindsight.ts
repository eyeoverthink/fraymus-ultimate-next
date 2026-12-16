// A stand-in for Hindsight 1.3.2's REST API, enough for the client, the core and verify: banks,
// retain, recall (by shared words; Hindsight uses embeddings, a reranker and its LLM), reflect,
// /health open, every other path behind the API key.
import { createServer, type Server } from 'node:http';

export type FakeHindsight = { url: string; key: string; banks: Map<string, Array<{ id: string; text: string; tags: string[] }>>; seen: Array<{ method: string; path: string; auth: string | undefined }>; close(): Promise<void> };

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]+/g) ?? []);

export async function fakeHindsight(key = 'test-key-not-a-secret'): Promise<FakeHindsight> {
  const banks = new Map<string, Array<{ id: string; text: string; tags: string[] }>>();
  const seen: FakeHindsight['seen'] = [];
  let n = 0;
  const srv: Server = createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    const path = (req.url ?? '').split('?')[0];
    seen.push({ method: req.method ?? '', path, auth: req.headers.authorization });
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (path === '/health') return send(200, { status: 'healthy' });
    if (req.headers.authorization !== `Bearer ${key}`) return send(401, { detail: 'unauthorized' });
    const body = text ? JSON.parse(text) : {};
    let m: RegExpExecArray | null;
    if ((m = /^\/v1\/default\/banks\/([^/]+)$/.exec(path)) && req.method === 'PUT') {
      if (!banks.has(m[1])) banks.set(m[1], []);
      return send(200, { bank_id: m[1], name: body.name });
    }
    if ((m = /^\/v1\/default\/banks\/([^/]+)\/memories$/.exec(path)) && req.method === 'POST') {
      if (!banks.has(m[1])) banks.set(m[1], []); // Hindsight makes a bank on first retain too
      for (const it of body.items ?? []) banks.get(m[1])!.push({ id: `m${++n}`, text: String(it.content), tags: it.tags ?? [] });
      return send(200, { success: true, bank_id: m[1], items_count: (body.items ?? []).length, async: !!body.async });
    }
    if ((m = /^\/v1\/default\/banks\/([^/]+)\/memories\/recall$/.exec(path)) && req.method === 'POST') {
      const bank = banks.get(m[1]);
      if (!bank) return send(404, { detail: 'bank not found' });
      const q = words(String(body.query ?? ''));
      const results = bank
        .map((x) => ({ x, s: [...words(x.text)].filter((w) => q.has(w)).length }))
        .filter((r) => r.s > 0)
        .sort((a, b) => b.s - a.s)
        .map(({ x }) => ({ id: x.id, text: x.text, type: 'world', tags: x.tags }));
      return send(200, { results });
    }
    if ((m = /^\/v1\/default\/banks\/([^/]+)\/reflect$/.exec(path)) && req.method === 'POST') {
      const bank = banks.get(m[1]);
      if (!bank) return send(404, { detail: 'bank not found' });
      const q = words(String(body.query ?? ''));
      const used = bank.filter((x) => [...words(x.text)].some((w) => q.has(w)));
      return send(200, { text: used.length ? `From memory: ${used.map((u) => u.text).join(' ')}` : 'I have no memories about that.' });
    }
    send(404, { detail: 'not found' });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  return { url, key, banks, seen, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

/** A stand-in for flygnn's HTTP tool interface (src/server.js): fixed answers, a write log. */
export async function fakeFlygnn(opts: { readOnly?: boolean } = {}) {
  const writes: Array<{ tool: string; args: any }> = [];
  const srv = createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const url = req.url ?? '';
    if (req.method === 'GET' && url === '/tools')
      return send(200, {
        result: ['prime', 'associate', 'predict', 'export', 'observe', 'reinforce'].map((name) => ({ name, write: name === 'observe' || name === 'reinforce', args: '{}', does: name })),
        readOnly: !!opts.readOnly,
      });
    const m = /^\/call\/([a-z]+)$/.exec(url);
    if (!m || req.method !== 'POST') return send(404, { error: 'use GET /tools or POST /call/<tool>' });
    const args = text ? JSON.parse(text) : {};
    if (['observe', 'reinforce'].includes(m[1])) {
      if (opts.readOnly) return send(403, { error: `${m[1]} writes; this is a read-only replica` });
      writes.push({ tool: m[1], args });
      return send(200, { result: { ok: true } });
    }
    if (m[1] === 'associate') {
      if (args.word !== 'rain') return send(404, { error: `unknown word "${args.word}"` });
      return send(200, { result: { word: 'rain', own: 0.715, ranking: [{ word: 'umbrella', readout: 0.292 }] } });
    }
    return send(200, { result: { tool: m[1] } });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(srv.address() as { port: number }).port}`, writes, close: () => new Promise<void>((r) => srv.close(() => r())) };
}
