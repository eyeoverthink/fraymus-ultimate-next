// A client for flygnn's tool interface (eyeoverthink/flygnn src/server.js, step 9 there):
//   GET  /tools                -> {result:[{name, write, args, does}], readOnly}
//   POST /call/<tool>  {args}  -> {result} or {error} with 400 / 403 / 404 / 409 / 500
// Read tools: prime, associate, predict, export. Write tools: observe, reinforce (one writer per
// state file; a read-only replica answers 403 to them). flygnn is an association service, not
// recall: its LoCoMo run (flygnn step 11) showed it doesn't help recall, so it never feeds recall.

import { MemoryError, type FetchFn } from './hindsight.ts';

export const FLYGNN_READ = ['prime', 'associate', 'predict', 'export'] as const;
export const FLYGNN_WRITE = ['observe', 'reinforce'] as const;
export type FlygnnTool = (typeof FLYGNN_READ)[number] | (typeof FLYGNN_WRITE)[number];
export const isFlygnnTool = (t: string): t is FlygnnTool => (FLYGNN_READ as readonly string[]).includes(t) || (FLYGNN_WRITE as readonly string[]).includes(t);
export const isFlygnnWrite = (t: string) => (FLYGNN_WRITE as readonly string[]).includes(t);

export class FlygnnClient {
  private readonly url: string;
  private readonly fetch: FetchFn;
  private readonly timeoutMs: number;

  constructor(opts: { url: string; fetch?: FetchFn; timeoutMs?: number }) {
    this.url = opts.url.replace(/\/+$/, '');
    this.fetch = opts.fetch ?? ((u, i) => fetch(u, i));
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  private async req(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<{ status: number; json: any }> {
    let res: Response;
    try {
      res = await this.fetch(this.url + path, {
        method,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new MemoryError(`flygnn is not reachable: ${e instanceof Error ? e.message : String(e)}`);
    }
    const text = await res.text();
    try {
      return { status: res.status, json: text ? JSON.parse(text) : null };
    } catch {
      return { status: res.status, json: null };
    }
  }

  async tools(signal?: AbortSignal): Promise<{ tools: Array<{ name: string; write: boolean; args: string; does: string }>; readOnly: boolean }> {
    const r = await this.req('GET', '/tools', undefined, signal);
    if (r.status !== 200 || !Array.isArray(r.json?.result)) throw new MemoryError(`flygnn /tools answered HTTP ${r.status}`);
    return { tools: r.json.result, readOnly: r.json.readOnly === true };
  }

  async call(tool: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<unknown> {
    if (!isFlygnnTool(tool)) throw new MemoryError(`unknown flygnn tool "${tool}"`, 404);
    const r = await this.req('POST', `/call/${tool}`, args, signal);
    if (r.status === 200 && r.json && 'result' in r.json) return r.json.result;
    const msg = typeof r.json?.error === 'string' ? r.json.error : `HTTP ${r.status}`;
    // flygnn's own 4xx answers are about the call (unknown word, read-only replica): pass them on as such.
    throw new MemoryError(`flygnn ${tool}: ${msg}`, r.status >= 400 && r.status < 500 ? r.status : 502);
  }
}
