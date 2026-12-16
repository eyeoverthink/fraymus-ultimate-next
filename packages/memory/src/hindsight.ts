// A client for Hindsight (Vectorize AI, MIT), the long-term memory the spine stack runs as
// fraymus-memory. Its REST API, as fraymus-spine's README and clients/verify.sh use it:
//   GET  /health                                       open
//   PUT  /v1/default/banks/<bank>                      {name}                 make the bank (idempotent)
//   POST /v1/default/banks/<bank>/memories             {async, items:[{content, context?, tags?}]}
//   POST /v1/default/banks/<bank>/memories/recall      {query, types?, max_tokens?, budget?} -> {results:[{text,…}]}
//   POST /v1/default/banks/<bank>/reflect              {query, budget?} -> {text, …}
// Every call but /health carries Authorization: Bearer <HINDSIGHT_API_KEY>.

export type FetchFn = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;

export type MemoryItem = { content: string; context?: string; tags?: string[] };
export type Recalled = { id: string | null; text: string; type: string | null; tags: string[] };

export class MemoryError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

const BANK = /^[A-Za-z0-9_-]{1,64}$/;

export class HindsightClient {
  readonly bank: string;
  private readonly url: string;
  private readonly key: string;
  private readonly fetch: FetchFn;
  private readonly timeoutMs: number;
  private bankReady = false;

  constructor(opts: { url: string; apiKey: string; bank?: string; fetch?: FetchFn; timeoutMs?: number }) {
    this.url = opts.url.replace(/\/+$/, '');
    this.key = opts.apiKey;
    this.bank = opts.bank ?? 'fraymus';
    if (!BANK.test(this.bank)) throw new MemoryError(`bank name "${this.bank}" must be 1-64 letters, digits, _ or -`, 400);
    this.fetch = opts.fetch ?? ((u, i) => fetch(u, i));
    this.timeoutMs = opts.timeoutMs ?? 180_000;
  }

  private async req(method: string, path: string, body?: unknown, auth = true, signal?: AbortSignal): Promise<{ status: number; json: any }> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (auth) headers.authorization = `Bearer ${this.key}`;
    let res: Response;
    try {
      res = await this.fetch(this.url + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new MemoryError(`Hindsight is not reachable: ${e instanceof Error ? e.message : String(e)}`);
    }
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json };
  }

  private fail(what: string, r: { status: number; json: any }): never {
    if (r.status === 401 || r.status === 403) throw new MemoryError(`Hindsight refused the API key (HTTP ${r.status})`);
    const detail = typeof r.json?.detail === 'string' ? `: ${r.json.detail.slice(0, 200)}` : '';
    throw new MemoryError(`Hindsight ${what} failed with HTTP ${r.status}${detail}`);
  }

  async health(signal?: AbortSignal): Promise<boolean> {
    try {
      return (await this.req('GET', '/health', undefined, false, signal ?? AbortSignal.timeout(10_000))).status === 200;
    } catch {
      return false;
    }
  }

  /** Make the bank if it isn't there yet. Hindsight treats PUT on an existing bank as an update. */
  async ensureBank(): Promise<void> {
    if (this.bankReady) return;
    const r = await this.req('PUT', `/v1/default/banks/${this.bank}`, { name: this.bank });
    if (r.status !== 200 && r.status !== 201) this.fail('making the bank', r);
    this.bankReady = true;
  }

  async retain(items: MemoryItem[], opts: { wait?: boolean; signal?: AbortSignal } = {}): Promise<{ stored: number; async: boolean }> {
    if (!items.length) throw new MemoryError('nothing to retain', 400);
    await this.ensureBank();
    const r = await this.req('POST', `/v1/default/banks/${this.bank}/memories`, { async: !(opts.wait ?? true), items }, true, opts.signal);
    if (r.status !== 200 && r.status !== 201 && r.status !== 202) this.fail('retain', r);
    return { stored: items.length, async: !(opts.wait ?? true) };
  }

  async recall(query: string, opts: { types?: string[]; maxTokens?: number; budget?: 'low' | 'mid' | 'high'; signal?: AbortSignal } = {}): Promise<Recalled[]> {
    const body: Record<string, unknown> = { query };
    if (opts.types) body.types = opts.types;
    if (opts.maxTokens) body.max_tokens = opts.maxTokens;
    if (opts.budget) body.budget = opts.budget;
    const r = await this.req('POST', `/v1/default/banks/${this.bank}/memories/recall`, body, true, opts.signal);
    if (r.status === 404) return []; // no bank yet: nothing has been retained
    if (r.status !== 200) this.fail('recall', r);
    const results = Array.isArray(r.json?.results) ? r.json.results : [];
    return results.map((x: any) => ({
      id: typeof x?.id === 'string' ? x.id : null,
      text: typeof x?.text === 'string' ? x.text : '',
      type: typeof x?.type === 'string' ? x.type : null,
      tags: Array.isArray(x?.tags) ? x.tags.filter((t: unknown) => typeof t === 'string') : [],
    }));
  }

  async reflect(query: string, opts: { budget?: 'low' | 'mid' | 'high'; signal?: AbortSignal } = {}): Promise<{ text: string }> {
    const r = await this.req('POST', `/v1/default/banks/${this.bank}/reflect`, { query, ...(opts.budget ? { budget: opts.budget } : {}) }, true, opts.signal);
    if (r.status === 404) return { text: '' };
    if (r.status !== 200) this.fail('reflect', r);
    return { text: typeof r.json?.text === 'string' ? r.json.text : '' };
  }
}
