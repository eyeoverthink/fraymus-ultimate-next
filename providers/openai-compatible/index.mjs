// Any OpenAI-style server. The same code backs the cloud providers; only the manifest differs.
const base = (ctx) => ctx.settings.baseUrl.replace(/\/+$/, '');

async function call(ctx, path, init = {}) {
  const headers = { accept: 'application/json', ...(init.headers ?? {}) };
  const key = await ctx.secret('apiKey');
  if (key) headers.authorization = `Bearer ${key}`;
  const r = await ctx.fetch(`${base(ctx)}${path}`, { ...init, headers, signal: ctx.signal });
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
  const r = await call(ctx, '/models');
  if (r.status === 401 || r.status === 403) return { ok: false, message: 'The server turned down the API key.' };
  return r.status === 200 ? { ok: true, message: `${r.body?.data?.length ?? 0} models.` } : { ok: false, message: `The server answered ${r.status}.` };
}

export async function listModels(ctx) {
  const r = await call(ctx, '/models');
  if (r.status !== 200) throw new Error(`The server answered ${r.status}.`);
  return (r.body?.data ?? []).map((m) => ({ id: m.id, name: m.id }));
}

export async function chat(ctx, request) {
  const r = await call(ctx, '/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) });
  return { status: r.status, body: r.body ?? { error: { message: r.text.slice(0, 500) } } };
}

// Step 12: speech, for voice servers that speak the OpenAI API (Speaches, Kokoro-FastAPI and others).
export async function speech(ctx, request) {
  const headers = { 'content-type': 'application/json' };
  const key = await ctx.secret('apiKey');
  if (key) headers.authorization = `Bearer ${key}`;
  const r = await ctx.fetch(`${base(ctx)}/audio/speech`, { method: 'POST', headers, body: JSON.stringify(request), signal: ctx.signal });
  const type = r.headers.get('content-type') ?? 'application/octet-stream';
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (r.status >= 200 && r.status < 300 && !type.includes('json')) return { status: r.status, audio: bytes, contentType: type };
  let error = `answered ${r.status}`;
  try {
    const body = JSON.parse(new TextDecoder().decode(bytes));
    error = body?.error?.message ?? body?.detail ?? error;
  } catch {
    /* not JSON */
  }
  return { status: r.status >= 200 && r.status < 300 ? 502 : r.status, audio: null, contentType: type, error: String(error).slice(0, 300) };
}
