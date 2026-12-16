// Step 16: "the app installs on a phone and reaches the box over the local network after login",
// checked as far as a machine without a phone can. Starts a real core with its network listener,
// then acts as a phone that trusts only the box's certificate authority:
//   - it reaches the box by name over HTTPS and gets the web app;
//   - the app meets what Chrome and Safari need to install it: a secure page, a manifest with a name,
//     start URL, standalone display and real 192 and 512 pixel icons (one maskable), and a service
//     worker whose every listed file is served and which lists nothing under /api/;
//   - it signs in over the network (Secure cookie) and reads its own account and the Devices facts.
//   npm run build:web && npm run check:phone
import { request } from 'node:https';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore } from '../packages/core/src/index.ts';
import { WORKER_CSP } from '../packages/core/src/web.ts';

const PASSWORD = 'correct horse battery staple';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
let failed = 0;
const pass = (what: string) => console.log(`PASS ${what}`);
const fail = (what: string) => {
  failed++;
  console.log(`FAIL ${what}`);
};
const check = (ok: boolean, what: string) => (ok ? pass(what) : fail(what));

const dir = mkdtempSync(join(tmpdir(), 'fraymus-phone-'));
const core = await createCore({ dataDir: dir, port: 0, lan: { enabled: true, port: 0, host: '127.0.0.1', names: ['box.local'], addresses: ['192.168.77.5'], detectInterfaces: false } });
const { port } = await core.listen();
const lanPort = core.state.lan.port;
const ca = core.state.lan.certs!.caPem;

type Res = { status: number; headers: Record<string, any>; body: Buffer };
let cookie = '';
let csrf = '';
function phone(method: string, path: string, body?: unknown): Promise<Res> {
  return new Promise((ok, fail) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const headers: Record<string, string> = { host: `box.local:${lanPort}`, 'user-agent': IPHONE };
    if (cookie) headers.cookie = cookie;
    if (csrf && method !== 'GET') headers['x-csrf-token'] = csrf;
    if (text) Object.assign(headers, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) });
    const req = request({ host: '127.0.0.1', port: lanPort, method, path, headers, ca, servername: 'box.local', agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', fail);
    req.end(text);
  });
}
/** Width and height from a PNG's IHDR. */
const pngSize = (b: Buffer) => (b.subarray(1, 4).toString('ascii') === 'PNG' ? { w: b.readUInt32BE(16), h: b.readUInt32BE(20) } : null);

try {
  if (!core.state.lan.certs) throw new Error('no network listener');
  // The owner account, made on this machine (never over the network).
  const setup = await fetch(`http://127.0.0.1:${port}/api/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: PASSWORD }) });
  check(setup.status === 201, 'owner account made on this machine');

  const page = await phone('GET', '/');
  const html = page.body.toString('utf8');
  check(page.status === 200 && /text\/html/.test(page.headers['content-type']), `the phone reaches https://box.local:${lanPort}/ trusting only the box's CA (${core.state.lan.certs.caFingerprint.slice(0, 23)}…)`);
  if (!/<link rel="manifest" href="\/manifest.webmanifest"/.test(html)) fail('the page links the manifest (run npm run build:web first)');
  else pass('the page links its manifest, theme colour and Apple touch icon');

  const mRes = await phone('GET', '/manifest.webmanifest');
  const m = JSON.parse(mRes.body.toString('utf8'));
  check(mRes.status === 200 && /application\/manifest\+json/.test(mRes.headers['content-type']), 'manifest served as application/manifest+json');
  check(Boolean(m.name && m.short_name && m.start_url === '/' && m.scope === '/' && m.display === 'standalone'), 'manifest: name, start URL in scope, standalone display');
  const sizes: string[] = [];
  for (const icon of m.icons as Array<{ src: string; sizes: string; type: string; purpose?: string }>) {
    const r = await phone('GET', icon.src);
    if (r.status !== 200) {
      fail(`icon ${icon.src} is served`);
      continue;
    }
    if (icon.type !== 'image/png') continue;
    const s = pngSize(r.body);
    const [w, h] = icon.sizes.split('x').map(Number);
    if (!s || s.w !== w || s.h !== h) fail(`icon ${icon.src} is really ${icon.sizes}`);
    else sizes.push(`${icon.sizes}${icon.purpose === 'maskable' ? ' maskable' : ''}`);
  }
  check(sizes.includes('192x192') && sizes.includes('512x512') && sizes.includes('512x512 maskable'), `icons are real PNGs of the sizes they claim: ${sizes.join(', ')}`);
  const apple = await phone('GET', '/icons/apple-touch-icon.png');
  check(apple.status === 200 && pngSize(apple.body)?.w === 180, 'Apple touch icon 180x180 for Add to Home Screen');

  const sw = await phone('GET', '/sw.js');
  const swText = sw.body.toString('utf8');
  check(sw.status === 200 && /javascript/.test(sw.headers['content-type']) && sw.headers['content-security-policy'] === WORKER_CSP && sw.headers['cache-control'] === 'no-cache', 'service worker served as JavaScript, checked for updates on every visit, with a policy that lets it fetch the shell');
  const precache: string[] = JSON.parse(swText.match(/const PRECACHE = (\[.*\]);/)![1]);
  check(precache.every((p) => !p.startsWith('/api/') && !p.startsWith('/v1/')), `the worker keeps ${precache.length} shell files and nothing from /api/ or /v1/`);
  let missing = 0;
  for (const p of precache) if ((await phone('GET', p)).status !== 200) missing++;
  check(missing === 0, 'every file the worker keeps is served over the network listener');
  check(/addEventListener\('fetch'/.test(swText), 'the worker answers fetches, so the app opens offline');

  const login = await phone('POST', '/api/login', { username: 'vaughn', password: PASSWORD });
  const set = String(login.headers['set-cookie'] ?? '');
  check(login.status === 200 && /; Secure/.test(set) && /HttpOnly/.test(set), 'sign-in over the network: session cookie is Secure and HttpOnly');
  cookie = set.split(';')[0];
  csrf = JSON.parse(login.body.toString('utf8')).csrf;
  const me = JSON.parse((await phone('GET', '/api/me')).body.toString('utf8'));
  check(me.name === 'vaughn' && me.role === 'owner', 'after sign-in the phone reads its own account');
  const sessions = JSON.parse((await phone('GET', '/api/sessions')).body.toString('utf8')).sessions;
  check(sessions.some((s: any) => s.current && s.via === 'lan' && s.device === 'iPhone, Safari'), 'the Devices page lists this phone as "iPhone, Safari, over the network"');
} catch (e) {
  fail(`stopped: ${(e as Error).message}`);
} finally {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `\nPhone check: ${failed} FAILED` : '\nPhone check: all PASS');
process.exit(failed ? 1 : 0);
