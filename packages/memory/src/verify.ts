// Port of fraymus-spine/clients/verify.sh: health, auth enforced, retain -> recall of a marker on
// the shared bank. The script printed lines; this returns them, each with pass or fail, so a test
// and scripts/verify-memory.mts can both use it.

export type VerifyLine = { check: string; ok: boolean; detail: string };

export async function verifyMemory(opts: {
  url: string;
  apiKey: string;
  bank?: string;
  marker?: string;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}): Promise<{ ok: boolean; lines: VerifyLine[] }> {
  const f = opts.fetch ?? ((u, i) => fetch(u, i));
  const u = opts.url.replace(/\/+$/, '');
  const b = opts.bank ?? 'fraymus';
  const marker = opts.marker ?? `fraymus-memory verify marker ${Date.now()}`;
  const lines: VerifyLine[] = [];
  const add = (check: string, ok: boolean, detail: string) => lines.push({ check, ok, detail });
  const json = { 'content-type': 'application/json' };
  const auth = { ...json, authorization: `Bearer ${opts.apiKey}` };
  const status = async (path: string, init: RequestInit, ms: number) => {
    try {
      return (await f(u + path, { ...init, signal: AbortSignal.timeout(ms) })).status;
    } catch (e) {
      return `unreachable (${e instanceof Error ? e.message : String(e)})`;
    }
  };

  const h = await status('/health', {}, 10_000);
  add('health', h === 200, `HTTP ${h}`);
  const na = await status(`/v1/default/banks/${b}/memories/recall`, { method: 'POST', headers: json, body: JSON.stringify({ query: 'x' }) }, 10_000);
  add('recall without the key is refused', na === 401 || na === 403, `HTTP ${na}`);
  const r = await status(`/v1/default/banks/${b}/memories`, { method: 'POST', headers: auth, body: JSON.stringify({ async: false, items: [{ content: marker, context: 'fraymus-memory verify' }] }) }, 180_000);
  add('retain (waits until stored)', r === 200 || r === 201, `HTTP ${r}`);
  let hits: string[] = [];
  try {
    const res = await f(`${u}/v1/default/banks/${b}/memories/recall`, { method: 'POST', headers: auth, body: JSON.stringify({ query: marker }), signal: AbortSignal.timeout(120_000) });
    const d = (await res.json()) as { results?: Array<{ text?: string }> };
    hits = (d.results ?? []).map((x) => x.text ?? '');
  } catch {
    hits = [];
  }
  const tail = marker.split(' ').pop()!;
  // Hindsight stores the facts its model pulls out of a text, not always the text word for word, so
  // any hit counts (as in verify.sh, which printed them); whether the marker's number survived is shown.
  add('recall returns the retained memory', hits.length > 0, `${hits.length} hits; marker number ${hits.some((t) => t.includes(tail)) ? 'found' : 'not in the wording'}`);
  return { ok: lines.every((l) => l.ok), lines };
}
