// Step 16: the box on the local network. A "phone" here is an HTTPS client that trusts only the
// box's CA, connects by the box's name, signs in, and is then signed out from the Devices list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore } from '../src/index.ts';

const PASSWORD = 'correct horse battery staple';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

type Res = { status: number; headers: Record<string, string | string[] | undefined>; body: any; raw: Buffer };

function call(kind: 'http' | 'https', port: number, method: string, path: string, opts: { host: string; ca?: string; servername?: string; checkIp?: string; cookie?: string; csrf?: string; ua?: string; body?: unknown }) {
  return new Promise<Res>((ok, fail) => {
    const text = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const headers: Record<string, string> = { host: opts.host };
    if (opts.cookie) headers.cookie = opts.cookie;
    if (opts.csrf) headers['x-csrf-token'] = opts.csrf;
    if (opts.ua) headers['user-agent'] = opts.ua;
    if (text) Object.assign(headers, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) });
    const base = { host: '127.0.0.1', port, method, path, headers };
    const done = (res: import('node:http').IncomingMessage) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        let body: any = null;
        try {
          body = raw.length ? JSON.parse(raw.toString('utf8')) : null;
        } catch {
          body = null;
        }
        ok({ status: res.statusCode ?? 0, headers: res.headers, body, raw });
      });
    };
    const req = kind === 'http'
      ? httpRequest(base, done)
      : httpsRequest({
          ...base, ca: opts.ca, servername: opts.servername, rejectUnauthorized: true, agent: false,
          // A phone that typed the box's address checks the address, not the name.
          ...(opts.checkIp ? { checkServerIdentity: (_h: string, cert: { raw: Buffer }) => (new X509Certificate(cert.raw).checkIP(opts.checkIp!) ? undefined : new Error(`not for ${opts.checkIp}`)) } : {}),
        }, done);
    req.on('error', fail);
    req.end(text);
  });
}

async function start() {
  const dir = mkdtempSync(join(tmpdir(), 'fraymus-lan-'));
  const core = await createCore({
    dataDir: dir,
    port: 0,
    lan: { enabled: true, port: 0, host: '127.0.0.1', names: ['box.local'], addresses: ['192.168.77.5'], detectInterfaces: false },
  });
  const { port } = await core.listen();
  const lanPort = core.state.lan.port;
  const local = { host: `127.0.0.1:${port}` };
  const setup = await call('http', port, 'POST', '/api/setup', { ...local, body: { username: 'vaughn', password: PASSWORD } });
  assert.equal(setup.status, 201);
  const ownerCookie = String(setup.headers['set-cookie']).split(';')[0];
  return { core, dir, port, lanPort, local, owner: { cookie: ownerCookie, csrf: setup.body.csrf as string } };
}

test('a phone that trusts the box CA reaches the box by name over HTTPS, signs in, and is signed out from Devices', async () => {
  const { core, dir, port, lanPort, local, owner } = await start();
  try {
    // On this machine: the Devices page's facts.
    const info = await call('http', port, 'GET', '/api/lan', { ...local, cookie: owner.cookie });
    assert.equal(info.status, 200);
    assert.equal(info.body.enabled, true);
    assert.deepEqual(info.body.urls.sort(), [`https://192.168.77.5:${lanPort}`, `https://box.local:${lanPort}`]);
    const caPem = core.state.lan.certs!.caPem;

    // The phone downloads the CA (first visit, before trusting it) and checks its fingerprint against the page.
    const dl = await call('http', port, 'GET', '/fraymus-ca.crt', local);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers['content-type'], 'application/x-x509-ca-cert');
    const fp = createHash('sha256').update(dl.raw).digest('hex').toUpperCase().match(/../g)!.join(':');
    assert.equal(fp, info.body.caFingerprint);
    assert.ok(new X509Certificate(dl.raw).ca);

    const phone = { host: `box.local:${lanPort}`, ca: caPem, servername: 'box.local', ua: IPHONE };
    // Without the CA the phone refuses the box.
    await assert.rejects(call('https', lanPort, 'GET', '/api/health', { host: phone.host, servername: 'box.local' }), /self.signed|unable to verify|certificate/i);
    // With it: a verified connection.
    const health = await call('https', lanPort, 'GET', '/api/health', phone);
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);

    // The owner account can never be made over the network.
    const setupAgain = await call('https', lanPort, 'GET', '/api/setup', phone);
    assert.equal(setupAgain.body.needsSetup, false);

    // Sign in from the phone: the cookie is Secure.
    const login = await call('https', lanPort, 'POST', '/api/login', { ...phone, body: { username: 'vaughn', password: PASSWORD } });
    assert.equal(login.status, 200);
    const setCookie = String(login.headers['set-cookie']);
    assert.match(setCookie, /; Secure/);
    assert.match(setCookie, /SameSite=Strict/);
    const phoneCookie = setCookie.split(';')[0];
    const me = await call('https', lanPort, 'GET', '/api/me', { ...phone, cookie: phoneCookie });
    assert.equal(me.body.name, 'vaughn');
    // A change with the CSRF token works; without it, refused.
    const put = await call('https', lanPort, 'PUT', '/api/settings/ui.theme', { ...phone, cookie: phoneCookie, csrf: login.body.csrf, body: { value: 'dark' } });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    const noCsrf = await call('https', lanPort, 'PUT', '/api/settings/ui.theme', { ...phone, cookie: phoneCookie, body: { value: 'light' } });
    assert.equal(noCsrf.status, 403);

    // Devices: this machine and the iPhone, with how each reached the box.
    const list = await call('http', port, 'GET', '/api/sessions', { ...local, cookie: owner.cookie });
    const iphone = list.body.sessions.find((s: any) => s.via === 'lan');
    assert.equal(iphone.device, 'iPhone, Safari');
    assert.equal(list.body.sessions.find((s: any) => s.current).via, 'local');
    // Sign the iPhone out from this machine: its next call is refused.
    const del = await call('http', port, 'DELETE', `/api/sessions/${iphone.id}`, { ...local, cookie: owner.cookie, csrf: owner.csrf });
    assert.equal(del.status, 200);
    const after = await call('https', lanPort, 'GET', '/api/me', { ...phone, cookie: phoneCookie });
    assert.equal(after.status, 401);
  } finally {
    await core.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the network listener answers only its own names, only over HTTPS', async () => {
  const { core, dir, lanPort } = await start();
  const ca = core.state.lan.certs!.caPem;
  try {
    for (const host of ['evil.example:' + lanPort, 'box.local', `127.0.0.1:${lanPort}`, `localhost:${lanPort}`]) {
      const r = await call('https', lanPort, 'GET', '/api/health', { host, ca, servername: 'box.local' });
      assert.equal(r.status, 403, host);
    }
    // By address: the certificate covers it, so a client checking the IP accepts it.
    const byIp = await call('https', lanPort, 'GET', '/api/health', { host: `192.168.77.5:${lanPort}`, ca, checkIp: '192.168.77.5' });
    assert.equal(byIp.status, 200);
    // Plain HTTP to the network port gets no answer from the core.
    const plain = await call('http', lanPort, 'GET', '/api/health', { host: `box.local:${lanPort}` }).catch((e) => e);
    assert.ok(plain instanceof Error || plain.status === 400, 'plain HTTP is not served');
  } finally {
    await core.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('without lan.enabled there is no network listener and no CA', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fraymus-lan-off-'));
  const core = await createCore({ dataDir: dir, port: 0 });
  try {
    const { port, lanUrls } = await core.listen();
    assert.equal(core.lanServer, null);
    assert.deepEqual(lanUrls, []);
    const r = await call('http', port, 'GET', '/fraymus-ca.crt', { host: `127.0.0.1:${port}` });
    assert.equal(r.status, 404);
  } finally {
    await core.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
