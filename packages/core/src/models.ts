// The model gateway's place in the core (step 7): one OpenAI-style endpoint for agents and apps,
// provider settings and routes for the owner, and a MODEL_RECEIPT for every call. A receipt names
// the route, provider, model, time taken and token counts; never the messages or the answer.

import type { Db } from './db.ts';
import type { AnchoredChain } from './anchor.ts';
import { HttpError, type Route, type RouteContext } from './http.ts';
import { Gateway, GatewayError, MAX_SPEECH_CHARS, SPEECH_FORMATS, type ModelRoute, type ProviderStore } from '../../gateway/src/index.ts';

export class DbProviderStore implements ProviderStore {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }
  values(id: string) {
    const rows = this.db.prepare('SELECT key, value_json FROM provider_values WHERE provider_id = ?').all(id) as { key: string; value_json: string }[];
    return Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value_json)]));
  }
  saveValue(id: string, key: string, value: unknown) {
    if (value === null) this.db.prepare('DELETE FROM provider_values WHERE provider_id = ? AND key = ?').run(id, key);
    else this.db.prepare('INSERT INTO provider_values (provider_id, key, value_json) VALUES (?, ?, ?) ON CONFLICT(provider_id, key) DO UPDATE SET value_json = excluded.value_json').run(id, key, JSON.stringify(value));
  }
  secret(id: string, key: string) {
    return (this.db.prepare('SELECT value FROM provider_secrets WHERE provider_id = ? AND key = ?').get(id, key) as { value: string } | undefined)?.value ?? null;
  }
  setSecret(id: string, key: string, value: string | null) {
    if (value === null) this.db.prepare('DELETE FROM provider_secrets WHERE provider_id = ? AND key = ?').run(id, key);
    else this.db.prepare('INSERT INTO provider_secrets (provider_id, key, value) VALUES (?, ?, ?) ON CONFLICT(provider_id, key) DO UPDATE SET value = excluded.value').run(id, key, value);
  }
}

export function loadRoutes(db: Db): ModelRoute[] {
  return (db.prepare('SELECT name, local_only, targets_json FROM model_routes ORDER BY name').all() as { name: string; local_only: number; targets_json: string }[]).map((r) => ({
    name: r.name,
    localOnly: r.local_only === 1,
    targets: JSON.parse(r.targets_json),
  }));
}

const openAiError = (e: GatewayError) => ({
  status: e.status,
  body: { error: { message: e.message, type: e.type, attempts: e.attempts } },
});

export function buildModelRoutes(db: Db, chain: AnchoredChain, gateway: Gateway): Route[] {
  const owner = (ctx: RouteContext) => ctx.principal!.name;
  const wrap = async <T>(fn: () => Promise<T> | T): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof GatewayError) throw new HttpError(e.status, e.message);
      throw e;
    }
  };
  const target = { type: 'object', additionalProperties: false, required: ['provider', 'model'], properties: { provider: { type: 'string', maxLength: 48 }, model: { type: 'string', minLength: 1, maxLength: 200 } } };

  return [
    {
      method: 'POST', path: '/v1/audio/speech', access: 'agent', tag: 'models', maxBody: 64 * 1024,
      summary: 'OpenAI-style speech (step 12): text to audio through a route whose providers speak, like Speaches. A local-only route never leaves the local network.',
      body: {
        type: 'object', required: ['model', 'input'], additionalProperties: false,
        properties: {
          model: { type: 'string', minLength: 1, maxLength: 300 },
          input: { type: 'string', minLength: 1, maxLength: MAX_SPEECH_CHARS },
          voice: { type: 'string', maxLength: 100 },
          response_format: { enum: [...SPEECH_FORMATS] },
          speed: { type: 'number', minimum: 0.25, maximum: 4 },
        },
      },
      responses: { '200': 'The audio, with x-fraymus-route, -provider and -model headers', '400': 'Bad request', '404': 'No such model', '503': 'No listed voice could answer' },
      async handler(ctx) {
        const req = ctx.body as Record<string, unknown>;
        const started = Date.now();
        try {
          const out = await gateway.speech(req);
          await chain.append({
            type: 'MODEL_RECEIPT',
            what: `speech via ${out.route ?? 'direct'} → ${out.provider}/${out.model} ok in ${Date.now() - started} ms; ${String(req.input).length} chars → ${out.audio.length} bytes`,
            who: owner(ctx),
          });
          ctx.res.writeHead(200, {
            'content-type': out.contentType,
            'content-length': String(out.audio.length),
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'x-fraymus-route': out.route ?? '',
            'x-fraymus-provider': out.provider,
            'x-fraymus-model': out.model,
          });
          ctx.res.end(Buffer.from(out.audio));
          return { handled: true };
        } catch (e) {
          if (!(e instanceof GatewayError)) throw e;
          await chain.append({
            type: 'MODEL_RECEIPT',
            what: `speech for ${String(req.model).slice(0, 120)} failed (${e.type}) after ${e.attempts.map((a) => a.provider).join(', ') || 'no provider'}`,
            who: owner(ctx),
          });
          return openAiError(e);
        }
      },
    },
    {
      method: 'POST', path: '/v1/chat/completions', access: 'agent', tag: 'models', maxBody: 1024 * 1024,
      summary: 'OpenAI-style chat. model is a route name (GET /v1/models) or provider/model. A local-only route never leaves the local network.',
      body: {
        type: 'object', required: ['model', 'messages'],
        properties: { model: { type: 'string', minLength: 1, maxLength: 300 }, messages: { type: 'array', minItems: 1, maxItems: 1000 }, stream: { type: 'boolean' } },
      },
      responses: { '200': 'A chat.completion, with x_fraymus naming the route, provider and model used', '400': 'Bad request', '404': 'No such model', '503': 'No listed provider could answer' },
      async handler(ctx) {
        const req = ctx.body as Record<string, unknown>;
        const started = Date.now();
        try {
          const out = await gateway.chat(req);
          const usage = (out.body.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number };
          await chain.append({
            type: 'MODEL_RECEIPT',
            what: `chat via ${out.route ?? 'direct'} → ${out.provider}/${out.model} ok in ${Date.now() - started} ms${out.attempts.length > 1 ? ` after ${out.attempts.length - 1} failed` : ''}; tokens ${usage.prompt_tokens ?? '?'}+${usage.completion_tokens ?? '?'}`,
            who: owner(ctx),
          });
          return { body: out.body };
        } catch (e) {
          if (!(e instanceof GatewayError)) throw e;
          await chain.append({
            type: 'MODEL_RECEIPT',
            what: `chat for ${String(req.model).slice(0, 120)} failed (${e.type}) after ${e.attempts.map((a) => a.provider).join(', ') || 'no provider'}`,
            who: owner(ctx),
          });
          return openAiError(e);
        }
      },
    },
    {
      method: 'GET', path: '/v1/models', access: 'agent', tag: 'models', summary: 'The routes callers can name as model',
      responses: { '200': 'OpenAI-style model list' },
      handler: () => ({ body: { object: 'list', data: gateway.listModelNames() } }),
    },
    {
      method: 'GET', path: '/api/providers', access: 'owner', tag: 'models', summary: 'Model providers, their settings and which secrets are set (never the values)',
      responses: { '200': 'One entry per provider' },
      handler: () => ({ body: { providers: gateway.listProviders(), problems: gateway.problems } }),
    },
    {
      method: 'PUT', path: '/api/providers/:id/settings', access: 'owner', tag: 'models',
      summary: 'Save a provider\'s settings. A secret: text sets it, "" keeps it, null removes it.',
      body: { type: 'object', additionalProperties: false, required: ['values'], properties: { values: { type: 'object' } } },
      responses: { '200': 'Saved', '400': 'Unknown or bad setting', '404': 'No such provider' },
      async handler(ctx) {
        const { values } = ctx.body as { values: Record<string, unknown> };
        await wrap(() => gateway.saveSettings(ctx.params.id, values));
        const secrets = Object.keys(values).filter((k) => gateway.provider(ctx.params.id).manifest.settings.find((f) => f.key === k)?.type === 'secret');
        await chain.append({ type: 'ACCESS', what: `provider ${ctx.params.id} settings saved (${Object.keys(values).join(', ')}${secrets.length ? `; secrets changed: ${secrets.join(', ')}` : ''})`, who: owner(ctx) });
        return { body: { ok: true } };
      },
    },
    {
      method: 'GET', path: '/api/providers/:id/health', access: 'owner', tag: 'models', summary: 'Ask a provider whether it is up',
      responses: { '200': 'ok, message, ms', '404': 'No such provider' },
      handler: (ctx) => wrap(async () => ({ body: await gateway.health(ctx.params.id) })),
    },
    {
      method: 'GET', path: '/api/providers/:id/models', access: 'owner', tag: 'models', summary: 'The models a provider offers',
      responses: { '200': 'id and name of each model', '502': 'The provider could not list them' },
      handler: (ctx) => wrap(async () => ({ body: await gateway.models(ctx.params.id) })),
    },
    {
      method: 'GET', path: '/api/model-routes', access: 'owner', tag: 'models', summary: 'Routes: a model name and the providers it may use, in order',
      responses: { '200': 'The routes' },
      handler: () => ({ body: loadRoutes(db) }),
    },
    {
      method: 'PUT', path: '/api/model-routes/:name', access: 'owner', tag: 'models',
      summary: 'Save a route. A local-only route may list only providers that stay on the local network.',
      body: {
        type: 'object', additionalProperties: false, required: ['localOnly', 'targets'],
        properties: { localOnly: { type: 'boolean' }, targets: { type: 'array', minItems: 1, maxItems: 5, items: target } },
      },
      responses: { '200': 'Saved', '400': 'The route breaks a rule' },
      async handler(ctx) {
        const { localOnly, targets } = ctx.body as Omit<ModelRoute, 'name'>;
        const route: ModelRoute = { name: ctx.params.name, localOnly, targets };
        const problems = gateway.checkRoute(route);
        if (problems.length) throw new HttpError(400, problems.join(' '));
        db.prepare('INSERT INTO model_routes (name, local_only, targets_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET local_only = excluded.local_only, targets_json = excluded.targets_json, updated_at = excluded.updated_at')
          .run(route.name, localOnly ? 1 : 0, JSON.stringify(targets), ctx.now);
        await chain.append({ type: 'ACCESS', what: `model route ${route.name} saved (${localOnly ? 'local-only' : 'may leave the network'}): ${targets.map((t) => `${t.provider}/${t.model}`).join(' → ')}`, who: owner(ctx) });
        return { body: route };
      },
    },
    {
      method: 'DELETE', path: '/api/model-routes/:name', access: 'owner', tag: 'models', summary: 'Remove a route',
      responses: { '200': 'Removed', '404': 'No such route' },
      async handler(ctx) {
        const r = db.prepare('DELETE FROM model_routes WHERE name = ?').run(ctx.params.name);
        if (!r.changes) throw new HttpError(404, 'No such route.');
        await chain.append({ type: 'ACCESS', what: `model route ${ctx.params.name} removed`, who: owner(ctx) });
        return { body: { ok: true } };
      },
    },
  ];
}
