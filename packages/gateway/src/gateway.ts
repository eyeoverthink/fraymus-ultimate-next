// The model gateway: one OpenAI-style endpoint in front of every model source.
//
// Providers are plugins, as in ai-creation-studio's server/plugins.mjs: a folder with a manifest
// (here fraymus-provider/1, which adds the network the provider may reach) and an .mjs file that
// exports healthCheck(ctx), listModels(ctx) and, new here, chat(ctx, request). A plugin's code is
// loaded only when it is used, and it gets a fetch that is held to its declared network.
//
// Routes name a model for callers ("fraymus-local") and list the provider/model pairs to try, in
// order. A local-only route may list only providers that never leave the local network; the
// gateway refuses to save one that breaks that, and checks it again on every call. A failed
// provider is never replaced by one the route doesn't list, so nothing goes to the cloud unless
// the owner put a cloud provider in that route. A request for "provider/model" goes to that one
// provider with no fallback at all.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validate } from '../../contracts/src/validate.ts';
import { NetworkRefused, safeFetch, type IpClass, type NetworkClass } from './net.ts';

export interface ProviderManifest {
  schema: 'fraymus-provider/1';
  id: string;
  name: string;
  version: string;
  kind: 'local' | 'online';
  capabilities: string[];
  description?: string;
  entry: string;
  settings: { key: string; label: string; type: 'text' | 'url' | 'secret' | 'number' | 'boolean'; required?: boolean; default?: unknown; help?: string }[];
  network: NetworkClass;
}

export interface ProviderContext {
  provider: { id: string; name: string; version: string };
  settings: Readonly<Record<string, unknown>>;
  secret(key: string): Promise<string | null>;
  fetch: ReturnType<typeof safeFetch>;
  signal: AbortSignal;
}

export interface ChatResult {
  status: number;
  body: unknown;
}

/** Step 12: speech from a voice service (OpenAI-style /audio/speech). The audio comes back as bytes. */
export interface SpeechResult {
  status: number;
  audio: Uint8Array | null;
  contentType: string;
  error?: string;
}

interface ProviderModule {
  healthCheck(ctx: ProviderContext): Promise<{ ok: boolean; message?: string }>;
  listModels(ctx: ProviderContext): Promise<unknown[]>;
  chat(ctx: ProviderContext, request: Record<string, unknown>): Promise<ChatResult>;
  speech?(ctx: ProviderContext, request: Record<string, unknown>): Promise<SpeechResult>;
}

export const SPEECH_FORMATS = ['wav', 'mp3', 'flac', 'opus', 'aac', 'pcm'] as const;
export const MAX_SPEECH_CHARS = 4096;

/** Where a provider's settings live. Secrets are kept apart and never listed. */
export interface ProviderStore {
  values(providerId: string): Record<string, unknown>;
  saveValue(providerId: string, key: string, value: unknown | null): void;
  secret(providerId: string, key: string): string | null;
  setSecret(providerId: string, key: string, value: string | null): void;
}

export interface ModelRoute {
  name: string;
  localOnly: boolean;
  targets: { provider: string; model: string }[];
}

export interface Attempt {
  provider: string;
  model: string;
  ok: boolean;
  ms: number;
  error?: string;
}

export class GatewayError extends Error {
  readonly status: number;
  readonly type: string;
  readonly attempts: Attempt[];
  constructor(status: number, type: string, message: string, attempts: Attempt[] = []) {
    super(message);
    this.status = status;
    this.type = type;
    this.attempts = attempts;
  }
}

export interface GatewayOptions {
  /** Folders that hold provider folders. An entry may point to code in a sibling folder of the same root. */
  dirs: string[];
  store: ProviderStore;
  routes: () => ModelRoute[];
  /** For tests: how addresses are classed. */
  classify?: (ip: string) => IpClass;
  healthTimeoutMs?: number;
  chatTimeoutMs?: number;
}

interface Loaded {
  manifest: ProviderManifest;
  root: string;
  entry: string;
}

/** Request fields passed on to providers; anything else a client sends is dropped. */
const PASSED = ['messages', 'temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'stop', 'seed', 'response_format', 'presence_penalty', 'frequency_penalty', 'tools', 'tool_choice'];

const ROUTE_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export class Gateway {
  private readonly opts: GatewayOptions;
  private loaded: Map<string, Loaded> | null = null;
  readonly problems: string[] = [];

  constructor(opts: GatewayOptions) {
    this.opts = opts;
  }

  /** Reads every provider manifest. A broken one is left out and reported. */
  providers(): Map<string, Loaded> {
    if (this.loaded) return this.loaded;
    const out = new Map<string, Loaded>();
    for (const root of this.opts.dirs) {
      if (!existsSync(root)) continue;
      for (const folder of readdirSync(root).sort()) {
        const file = join(root, folder, 'provider.json');
        if (!existsSync(file)) continue;
        try {
          const m = JSON.parse(readFileSync(file, 'utf8')) as ProviderManifest;
          const v = validate('provider', m);
          if (!v.ok) throw new Error(v.errors.join('; '));
          if (m.id !== folder) throw new Error(`id ${m.id} does not match its folder`);
          const entry = resolve(root, folder, m.entry);
          if (!entry.startsWith(resolve(root) + sep) || !existsSync(entry)) throw new Error(`entry ${m.entry} is missing or outside ${root}`);
          if (out.has(m.id)) throw new Error('the id is used twice');
          out.set(m.id, { manifest: m, root, entry });
        } catch (e) {
          this.problems.push(`${folder}: ${(e as Error).message}`);
        }
      }
    }
    this.loaded = out;
    return out;
  }

  provider(id: string): Loaded {
    const p = this.providers().get(id);
    if (!p) throw new GatewayError(404, 'not_found', `No provider named ${id}.`);
    return p;
  }

  /** What the settings page shows: manifest, saved values, and which secrets are set (never their values). */
  listProviders() {
    return [...this.providers().values()].map(({ manifest: m }) => {
      const saved = this.opts.store.values(m.id);
      const values: Record<string, unknown> = {};
      const secretsSet: Record<string, boolean> = {};
      for (const f of m.settings) {
        if (f.type === 'secret') secretsSet[f.key] = this.opts.store.secret(m.id, f.key) !== null;
        else if (saved[f.key] !== undefined) values[f.key] = saved[f.key];
        else if (f.default !== undefined) values[f.key] = f.default;
      }
      return { id: m.id, name: m.name, version: m.version, kind: m.kind, network: m.network, capabilities: m.capabilities, description: m.description ?? null, settings: m.settings, values, secretsSet };
    });
  }

  /** Saves settings. A secret: non-empty sets it, "" leaves it, null removes it. Unknown keys are refused. */
  saveSettings(id: string, values: Record<string, unknown>) {
    const { manifest: m } = this.provider(id);
    const byKey = new Map(m.settings.map((f) => [f.key, f]));
    for (const k of Object.keys(values)) if (!byKey.has(k)) throw new GatewayError(400, 'invalid_request', `${m.name} has no setting "${k}".`);
    const ops: (() => void)[] = [];
    for (const [k, v] of Object.entries(values)) {
      const f = byKey.get(k)!;
      if (f.type === 'secret') {
        if (v === null) ops.push(() => this.opts.store.setSecret(id, k, null));
        else if (typeof v === 'string' && v !== '') ops.push(() => this.opts.store.setSecret(id, k, v));
        else if (v !== '') throw new GatewayError(400, 'invalid_request', `${f.label} must be text.`);
        continue;
      }
      if (v === null) {
        ops.push(() => this.opts.store.saveValue(id, k, null));
        continue;
      }
      const c = coerce(f, v);
      ops.push(() => this.opts.store.saveValue(id, k, c));
    }
    for (const op of ops) op();
  }

  private context(p: Loaded, signal: AbortSignal): { ctx: ProviderContext; missing: string[] } {
    const m = p.manifest;
    const saved = this.opts.store.values(m.id);
    const settings: Record<string, unknown> = {};
    const missing: string[] = [];
    const secretKeys = new Set<string>();
    for (const f of m.settings) {
      if (f.type === 'secret') {
        secretKeys.add(f.key);
        if (f.required && this.opts.store.secret(m.id, f.key) === null) missing.push(f.label);
        continue;
      }
      const v = saved[f.key] ?? f.default;
      if (v !== undefined) settings[f.key] = v;
      if (f.required && (v === undefined || v === '')) missing.push(f.label);
    }
    return {
      missing,
      ctx: {
        provider: { id: m.id, name: m.name, version: m.version },
        settings: Object.freeze(settings),
        secret: async (key) => (secretKeys.has(key) ? this.opts.store.secret(m.id, key) : null),
        fetch: safeFetch({ network: m.network, classify: this.opts.classify }),
        signal,
      },
    };
  }

  private async load(p: Loaded): Promise<ProviderModule> {
    const mtime = statSync(p.entry).mtimeMs;
    const mod = await import(`${pathToFileURL(p.entry).href}?v=${mtime}`);
    for (const fn of ['healthCheck', 'listModels', 'chat']) {
      if (typeof mod[fn] !== 'function') throw new GatewayError(500, 'provider_error', `${p.manifest.name} must export ${fn}.`);
    }
    return mod as ProviderModule;
  }

  private async withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const ctrl = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ctrl.abort();
        reject(new Error(`No answer after ${ms / 1000} seconds.`));
      }, ms);
    });
    try {
      return await Promise.race([run(ctrl.signal), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  async health(id: string) {
    const p = this.provider(id);
    const started = Date.now();
    const done = (ok: boolean, message: string) => ({ ok, message: message.slice(0, 300), ms: Date.now() - started });
    try {
      return await this.withTimeout(this.opts.healthTimeoutMs ?? 10_000, async (signal) => {
        const { ctx, missing } = this.context(p, signal);
        if (missing.length) return done(false, `Fill in ${missing.join(', ')} first.`);
        const r = await (await this.load(p)).healthCheck(ctx);
        return done(r?.ok === true, String(r?.message ?? (r?.ok ? 'Healthy.' : 'Not healthy.')));
      });
    } catch (e) {
      return done(false, describe(e));
    }
  }

  async models(id: string) {
    const p = this.provider(id);
    try {
      return await this.withTimeout(this.opts.healthTimeoutMs ?? 10_000, async (signal) => {
        const { ctx, missing } = this.context(p, signal);
        if (missing.length) throw new GatewayError(400, 'invalid_request', `Fill in ${missing.join(', ')} first.`);
        const list = await (await this.load(p)).listModels(ctx);
        return (Array.isArray(list) ? list : []).slice(0, 500).flatMap((x) => {
          const m = x as { id?: unknown; name?: unknown };
          if (typeof x === 'string') return [{ id: x, name: x }];
          return typeof m?.id === 'string' ? [{ id: m.id, name: typeof m.name === 'string' ? m.name : m.id }] : [];
        });
      });
    } catch (e) {
      if (e instanceof GatewayError) throw e;
      throw new GatewayError(502, 'provider_unavailable', `${p.manifest.name} couldn't list models: ${describe(e)}`);
    }
  }

  /** Checks a route against the rules before it is saved. Returns the reasons it can't be. */
  checkRoute(r: ModelRoute): string[] {
    const problems: string[] = [];
    if (!ROUTE_NAME.test(r.name)) problems.push('A route name is lower-case letters, digits, dots, dashes and underscores.');
    if (r.name.includes('/')) problems.push('A route name cannot contain "/".');
    if (!Array.isArray(r.targets) || !r.targets.length || r.targets.length > 5) problems.push('A route lists one to five provider and model pairs.');
    for (const t of r.targets ?? []) {
      const p = this.providers().get(t.provider);
      if (!p) problems.push(`No provider named ${t.provider}.`);
      else if (r.localOnly && p.manifest.network === 'internet') problems.push(`${p.manifest.name} reaches the internet, so a local-only route cannot use it.`);
      if (typeof t.model !== 'string' || !t.model || t.model.length > 200) problems.push('Each target needs a model name.');
    }
    return problems;
  }

  /** Which provider/model pairs a request may use, in order. */
  plan(model: string): { route: ModelRoute | null; targets: { provider: Loaded; model: string }[] } {
    const route = this.opts.routes().find((r) => r.name === model) ?? null;
    if (route) {
      const problems = this.checkRoute(route);
      if (problems.length) throw new GatewayError(500, 'route_invalid', `The route ${route.name} breaks its own rules: ${problems.join(' ')}`);
      return { route, targets: route.targets.map((t) => ({ provider: this.provider(t.provider), model: t.model })) };
    }
    const slash = model.indexOf('/');
    if (slash > 0) {
      const p = this.providers().get(model.slice(0, slash));
      if (p) return { route: null, targets: [{ provider: p, model: model.slice(slash + 1) }] };
    }
    throw new GatewayError(404, 'model_not_found', `No route or provider for "${model}". Use a route name or provider/model.`);
  }

  /** POST /v1/chat/completions. Tries the route's targets in order; never one it doesn't list. */
  async chat(request: Record<string, unknown>): Promise<{ body: Record<string, unknown>; attempts: Attempt[]; route: string | null; provider: string; model: string }> {
    if (typeof request.model !== 'string' || !request.model) throw new GatewayError(400, 'invalid_request', 'Name a model.');
    if (!Array.isArray(request.messages) || !request.messages.length) throw new GatewayError(400, 'invalid_request', 'Send at least one message.');
    if (request.stream === true) throw new GatewayError(400, 'invalid_request', 'Streaming is not supported yet; send stream: false.');
    const { route, targets } = this.plan(request.model);
    const attempts: Attempt[] = [];
    for (const t of targets) {
      const m = t.provider.manifest;
      if (route?.localOnly && m.network === 'internet') throw new GatewayError(500, 'route_invalid', 'A local-only route reached a cloud provider.');
      const forward: Record<string, unknown> = { model: t.model, stream: false };
      for (const k of PASSED) if (request[k] !== undefined) forward[k] = request[k];
      const started = Date.now();
      try {
        const out = await this.withTimeout(this.opts.chatTimeoutMs ?? 120_000, async (signal) => {
          const { ctx, missing } = this.context(t.provider, signal);
          if (missing.length) throw new Unavailable(`Fill in ${missing.join(', ')} first.`);
          return (await this.load(t.provider)).chat(ctx, forward);
        });
        const ms = Date.now() - started;
        if (out.status >= 200 && out.status < 300 && isCompletion(out.body)) {
          attempts.push({ provider: m.id, model: t.model, ok: true, ms });
          const body = { ...(out.body as Record<string, unknown>), x_fraymus: { route: route?.name ?? null, provider: m.id, model: t.model, attempts: attempts.length } };
          return { body, attempts, route: route?.name ?? null, provider: m.id, model: t.model };
        }
        const reason = errorText(out.body) ?? `answered ${out.status}`;
        attempts.push({ provider: m.id, model: t.model, ok: false, ms, error: reason });
        // A request the provider says is wrong would be wrong everywhere: no fallback.
        if (out.status >= 400 && out.status < 500 && out.status !== 408 && out.status !== 429) {
          throw new GatewayError(out.status, 'provider_refused', `${m.name}: ${reason}`, attempts);
        }
      } catch (e) {
        if (e instanceof GatewayError) throw e;
        attempts.push({ provider: m.id, model: t.model, ok: false, ms: Date.now() - started, error: describe(e) });
      }
    }
    const names = attempts.map((a) => `${a.provider} (${a.error})`).join('; ');
    const tail = route?.localOnly ? ' This route is local-only, so nothing was sent anywhere else.' : route ? ' No other target is listed for this route.' : ' A provider/model request has no fallback.';
    throw new GatewayError(503, 'provider_unavailable', `No provider could answer: ${names}.${tail}`, attempts);
  }

  /** POST /v1/audio/speech (step 12): the same routes and rules as chat, to providers that speak. */
  async speech(request: Record<string, unknown>): Promise<{ audio: Uint8Array; contentType: string; attempts: Attempt[]; route: string | null; provider: string; model: string }> {
    if (typeof request.model !== 'string' || !request.model) throw new GatewayError(400, 'invalid_request', 'Name a model.');
    if (typeof request.input !== 'string' || !request.input.trim()) throw new GatewayError(400, 'invalid_request', 'Send the text to speak as input.');
    if (request.input.length > MAX_SPEECH_CHARS) throw new GatewayError(400, 'invalid_request', `Keep input under ${MAX_SPEECH_CHARS} characters.`);
    const format = request.response_format ?? 'wav';
    if (!(SPEECH_FORMATS as readonly unknown[]).includes(format)) throw new GatewayError(400, 'invalid_request', `response_format must be one of ${SPEECH_FORMATS.join(', ')}.`);
    const { route, targets } = this.plan(request.model);
    const attempts: Attempt[] = [];
    for (const t of targets) {
      const m = t.provider.manifest;
      if (route?.localOnly && m.network === 'internet') throw new GatewayError(500, 'route_invalid', 'A local-only route reached a cloud provider.');
      const started = Date.now();
      if (!m.capabilities.includes('speech')) {
        attempts.push({ provider: m.id, model: t.model, ok: false, ms: 0, error: 'does not speak' });
        continue;
      }
      const forward: Record<string, unknown> = { model: t.model, input: request.input, response_format: format };
      if (typeof request.voice === 'string') forward.voice = request.voice;
      if (typeof request.speed === 'number') forward.speed = request.speed;
      try {
        const out = await this.withTimeout(this.opts.chatTimeoutMs ?? 120_000, async (signal) => {
          const { ctx, missing } = this.context(t.provider, signal);
          if (missing.length) throw new Unavailable(`Fill in ${missing.join(', ')} first.`);
          const mod = await this.load(t.provider);
          if (!mod.speech) throw new Unavailable('its plugin has no speech');
          return mod.speech(ctx, forward);
        });
        const ms = Date.now() - started;
        if (out.status >= 200 && out.status < 300 && out.audio && out.audio.length > 0) {
          attempts.push({ provider: m.id, model: t.model, ok: true, ms });
          return { audio: out.audio, contentType: out.contentType, attempts, route: route?.name ?? null, provider: m.id, model: t.model };
        }
        const reason = out.error ?? `answered ${out.status}`;
        attempts.push({ provider: m.id, model: t.model, ok: false, ms, error: reason });
        if (out.status >= 400 && out.status < 500 && out.status !== 408 && out.status !== 429) {
          throw new GatewayError(out.status, 'provider_refused', `${m.name}: ${reason}`, attempts);
        }
      } catch (e) {
        if (e instanceof GatewayError) throw e;
        attempts.push({ provider: m.id, model: t.model, ok: false, ms: Date.now() - started, error: describe(e) });
      }
    }
    const names = attempts.map((a) => `${a.provider} (${a.error})`).join('; ');
    const tail = route?.localOnly ? ' This route is local-only, so nothing was sent anywhere else.' : '';
    throw new GatewayError(503, 'provider_unavailable', `No voice could answer: ${names}.${tail}`, attempts);
  }

  /** GET /v1/models: the routes, which callers should use. */
  listModelNames() {
    return this.opts.routes().map((r) => ({ id: r.name, object: 'model', owned_by: 'fraymus', local_only: r.localOnly, targets: r.targets }));
  }
}

class Unavailable extends Error {}

function coerce(f: ProviderManifest['settings'][number], v: unknown): unknown {
  const bad = (m: string) => new GatewayError(400, 'invalid_request', `${f.label} ${m}`);
  if (f.type === 'number') {
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n)) throw bad('must be a number.');
    return n;
  }
  if (f.type === 'boolean') {
    if (typeof v !== 'boolean') throw bad('must be true or false.');
    return v;
  }
  if (typeof v !== 'string' || v.length > 2000) throw bad('must be text.');
  if (f.type === 'url' && v !== '') {
    let u: URL;
    try {
      u = new URL(v);
    } catch {
      throw bad('must be a web address.');
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw bad('must start with http:// or https://.');
    if (u.username || u.password) throw bad('must not hold a name or password; use the key setting.');
  }
  return v;
}

function isCompletion(b: unknown): boolean {
  return !!b && typeof b === 'object' && Array.isArray((b as { choices?: unknown }).choices);
}

function errorText(b: unknown): string | null {
  const e = (b as { error?: { message?: unknown } | string } | null)?.error;
  if (typeof e === 'string') return e.slice(0, 300);
  if (e && typeof e.message === 'string') return e.message.slice(0, 300);
  return null;
}

function describe(e: unknown): string {
  if (e instanceof NetworkRefused) return e.message;
  const err = e as { code?: string; message?: string; cause?: { code?: string } };
  const code = err?.code ?? err?.cause?.code;
  if (code === 'ECONNREFUSED') return 'nothing is listening at that address';
  if (code === 'ENOTFOUND') return 'that host name does not resolve';
  if (code === 'ECONNRESET') return 'the connection was cut';
  return String(err?.message ?? e).slice(0, 300);
}
