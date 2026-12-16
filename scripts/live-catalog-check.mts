// Live check for step 5, run inside the core container on a machine with Docker (deploy/LIVE-CHECK.md):
//   docker exec -e FRAYMUS_OWNER=vaughn -e FRAYMUS_PASSWORD='…' fraymus_core \
//     node --disable-warning=ExperimentalWarning scripts/live-catalog-check.mts
// Goes through the core's own API, as the owner: installs Kiwix (which downloads the mini
// Wikipedia and checks its sha256), reads a page from it, updates it to 3.8.2, rolls back to
// 3.8.1, and tries an update to a tag that doesn't exist, which must change nothing.

const core = process.env.FRAYMUS_CORE_URL ?? 'http://127.0.0.1:8380';
const kiwix = process.env.FRAYMUS_KIWIX_URL ?? 'http://nomad_kiwix_server:8080';
const user = process.env.FRAYMUS_OWNER;
const password = process.env.FRAYMUS_PASSWORD;
if (!user || !password) throw new Error('Set FRAYMUS_OWNER and FRAYMUS_PASSWORD to the owner account.');

let cookie = '';
let csrf = '';
async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(core + path, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie, 'x-csrf-token': csrf } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, setCookie: res.headers.get('set-cookie') };
}

async function job(path: string, body: unknown = {}) {
  const started = await api('POST', path, body);
  if (started.status !== 202) return { state: `HTTP ${started.status}`, steps: [], error: started.body?.error };
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    const j = (await api('GET', `/api/jobs/${started.body.id}`)).body;
    if (j.state !== 'running') return j;
  }
}

async function page() {
  try {
    const r = await fetch(`${kiwix}/catalog/v2/entries`);
    const text = await r.text();
    return { status: r.status, hasWikipedia: /wikipedia/i.test(text) };
  } catch (e) {
    return { status: 0, hasWikipedia: false, error: String(e) };
  }
}

const results: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, detail = '') => {
  results.push([name, ok, detail]);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const image = async () => ((await api('GET', '/api/installed')).body as { appId: string; image: string }[]).find((r) => r.appId === 'nomad_kiwix_server')?.image;
const say = (j: { state: string; steps: { reasons: string[] }[]; error?: string }) => j.error ?? j.steps.flatMap((s) => s.reasons).join(' ');

const login = await api('POST', '/api/login', { username: user, password });
if (login.status !== 200) throw new Error(`Sign-in failed: HTTP ${login.status}`);
cookie = (login.setCookie ?? '').split(';')[0];
csrf = login.body.csrf;

if (!(await image())) {
  const j = await job('/api/apps/nomad_kiwix_server/install');
  check('install Kiwix (downloads the mini Wikipedia, checks its sha256, builds the library)', j.state === 'done', say(j));
} else {
  console.log('Kiwix is already installed; going on from there.');
}
let p = await page();
check('Kiwix serves its catalog with the Wikipedia book in it', p.status === 200 && p.hasWikipedia, `HTTP ${p.status}`);

let j = await job('/api/apps/nomad_kiwix_server/update', { tag: '3.8.2' });
p = await page();
check('update to 3.8.2', j.state === 'done' && (await image()) === 'ghcr.io/kiwix/kiwix-serve:3.8.2' && p.hasWikipedia, say(j));

j = await job('/api/apps/nomad_kiwix_server/rollback');
p = await page();
check('roll back to 3.8.1', j.state === 'done' && (await image()) === 'ghcr.io/kiwix/kiwix-serve:3.8.1' && p.hasWikipedia, say(j));

j = await job('/api/apps/nomad_kiwix_server/update', { tag: 'no-such-tag-fraymus-check' });
p = await page();
check('an update to a tag that does not exist changes nothing', j.state === 'failed' && (await image()) === 'ghcr.io/kiwix/kiwix-serve:3.8.1' && p.hasWikipedia, say(j));

const head = (await api('GET', '/api/receipts?limit=1000')).body;
check('the receipt chain verifies', head.verified === true, `${head.count} receipts`);

const failed = results.filter((r) => !r[1]).length;
console.log(failed ? `${failed} of ${results.length} checks failed.` : `All ${results.length} checks passed.`);
process.exit(failed ? 1 : 0);
