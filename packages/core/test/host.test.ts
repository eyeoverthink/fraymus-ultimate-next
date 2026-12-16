// The Host check (host.ts): a request addressed to another name is refused before routing,
// so a DNS-rebinding page cannot make the owner account or sign in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore, hostAllowed, normaliseHostEntry } from '../src/index.ts';

/** fetch() will not send a chosen Host header, so this uses node:http. */
function raw(port: number, method: string, path: string, headers: Record<string, string>, body?: unknown) {
  return new Promise<{ status: number; body: any }>((ok, fail) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: '127.0.0.1', port, method, path, headers: { ...headers, ...(text ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) } : {}) } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => ok({ status: res.statusCode ?? 0, body: data ? JSON.parse(data) : null }));
    });
    req.on('error', fail);
    req.end(text);
  });
}

test('hostAllowed: loopback names on the core port only', () => {
  for (const h of ['127.0.0.1:8380', 'localhost:8380', 'LOCALHOST:8380', '[::1]:8380']) assert.equal(hostAllowed(h, 8380), true, h);
  for (const h of ['127.0.0.1:8381', 'localhost', 'rebind.attacker.example:8380', '127.0.0.1.attacker.example:8380', 'user@127.0.0.1:8380', '127.0.0.1:8380/x', '', ' ']) {
    assert.equal(hostAllowed(h, 8380), false, JSON.stringify(h));
  }
  assert.equal(hostAllowed(undefined, 8380), false);
  assert.equal(hostAllowed('localhost', 80), true, 'no port means 80');
});

test('hostAllowed: the bound address and the owner list', () => {
  assert.equal(hostAllowed('192.168.1.5:8380', 8380, { boundHost: '192.168.1.5' }), true);
  assert.equal(hostAllowed('0.0.0.0:8380', 8380, { boundHost: '0.0.0.0' }), false, 'a wildcard bind is not a name');
  assert.equal(hostAllowed('[fd00::5]:8380', 8380, { boundHost: 'fd00::5' }), true);
  const allowed = new Set([normaliseHostEntry('Box.LAN:8380')!]);
  assert.equal(hostAllowed('box.lan:8380', 8380, { allowed }), true);
  assert.equal(hostAllowed('box.lan:9999', 8380, { allowed }), false);
  assert.equal(normaliseHostEntry('box.lan'), null, 'an entry needs a port');
  assert.equal(normaliseHostEntry('http://box.lan:8380'), null);
});

test('a stranger Host cannot make the owner account; the same request from 127.0.0.1 can', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fraymus-core-host-'));
  const core = await createCore({ dataDir: dir, port: 0 });
  try {
    const { port } = await core.listen();
    const creds = { username: 'owner', password: 'correct horse battery staple' };
    // DNS rebinding: the page's own name, with a matching Origin, sent from this machine
    const forged = await raw(port, 'POST', '/api/setup', { host: `rebind.attacker.example:${port}`, origin: `http://rebind.attacker.example:${port}` }, creds);
    assert.equal(forged.status, 403);
    for (const path of ['/api/health', '/api/setup']) {
      assert.equal((await raw(port, 'GET', path, { host: `rebind.attacker.example:${port}` })).status, 403, path);
    }
    assert.equal((await raw(port, 'POST', '/api/login', { host: `rebind.attacker.example:${port}` }, creds)).status, 403);
    assert.equal((await raw(port, 'GET', '/api/setup', { host: `127.0.0.1:${port}` })).body.needsSetup, true, 'no owner was made');
    assert.equal((await raw(port, 'POST', '/api/setup', { host: `localhost:${port}` }, creds)).status, 201);
  } finally {
    await core.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createCore refuses an allowedHosts entry that is not host:port', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fraymus-core-host-'));
  try {
    await assert.rejects(createCore({ dataDir: dir, port: 0, allowedHosts: ['box.lan'] }), /host:port/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
