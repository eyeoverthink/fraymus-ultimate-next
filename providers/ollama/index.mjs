// Ollama: its own API for health and models, its OpenAI-style endpoint for chat.
// ctx: settings, secret(key), fetch (held to this provider's network), signal (time limit).
const base = (ctx) => ctx.settings.baseUrl.replace(/\/+$/, '');

async function json(ctx, path, init = {}) {
  const r = await ctx.fetch(`${base(ctx)}${path}`, { ...init, signal: ctx.signal });
  const text = await r.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: r.status, body, text };
}

export async function healthCheck(ctx) {
  const r = await json(ctx, '/api/version');
  return r.status === 200 && r.body?.version ? { ok: true, message: `Ollama ${r.body.version}.` } : { ok: false, message: `Ollama answered ${r.status}.` };
}

export async function listModels(ctx) {
  const r = await json(ctx, '/api/tags');
  if (r.status !== 200) throw new Error(`Ollama answered ${r.status}.`);
  return (r.body?.models ?? []).map((m) => ({ id: m.name, name: m.name, capabilities: ['text'] }));
}

export async function chat(ctx, request) {
  const r = await json(ctx, '/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(request),
  });
  return { status: r.status, body: r.body ?? { error: { message: r.text.slice(0, 500) } } };
}
