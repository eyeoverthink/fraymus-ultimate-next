import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { X509Certificate } from 'node:crypto';
import { createServer, connect } from 'node:tls';
import { ensureLanCerts, isPrivateIp, makeLeaf } from '../src/index.ts';
import { cidrBytes, subjectOf } from '../src/x509.ts';
import { namedBits, oid, time, uint } from '../src/der.ts';

const NOW = Date.parse('2026-12-16T18:00:00Z');
const dir = () => join(mkdtempSync(join(tmpdir(), 'lan-')), 'lan');

/** Connect to a TLS server presenting `cert`, trusting only `ca`, as `servername` or an IP. */
async function handshake(certChain: string, key: string, ca: string, host: { servername?: string; checkIp?: string }): Promise<string> {
  const server = createServer({ cert: certChain, key }, (s) => s.end('hello'));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as { port: number }).port;
  try {
    return await new Promise<string>((ok, fail) => {
      const s = connect({
        host: '127.0.0.1',
        port,
        ca,
        servername: host.servername,
        checkServerIdentity: (_name, cert) => {
          const want = host.servername ?? host.checkIp!;
          const x = new X509Certificate(cert.raw);
          return (host.servername ? x.checkHost(want) : x.checkIP(want)) ? undefined : new Error(`certificate is not for ${want}`);
        },
      });
      let data = '';
      s.on('data', (d) => (data += d));
      s.on('end', () => ok(data));
      s.on('error', fail);
    });
  } finally {
    server.close();
  }
}

test('DER pieces encode as RFC 5280 asks', () => {
  assert.equal(oid('1.2.840.10045.4.3.2').toString('hex'), '06082a8648ce3d040302');
  assert.equal(uint(Buffer.from([0x80])).toString('hex'), '02020080');
  assert.equal(uint(Buffer.from([0, 0, 5])).toString('hex'), '020105');
  assert.equal(namedBits([0]).toString('hex'), '03020780'); // digitalSignature
  assert.equal(namedBits([5, 6]).toString('hex'), '03020106'); // keyCertSign, cRLSign
  assert.equal(time(Date.parse('2026-12-16T18:00:00Z')).toString('ascii').slice(2), '261216180000Z');
  assert.equal(time(Date.parse('2050-01-01T00:00:00Z'))[0], 0x18); // GeneralizedTime from 2050
  assert.equal(cidrBytes('192.168.0.0/16').toString('hex'), 'c0a80000ffff0000');
  assert.ok(isPrivateIp('192.168.1.4') && isPrivateIp('10.1.2.3') && isPrivateIp('100.100.1.1') && isPrivateIp('fd12::5'));
  assert.ok(!isPrivateIp('8.8.8.8') && !isPrivateIp('172.32.0.1') && !isPrivateIp('2001:db8::1'));
});

test('the CA and server certificate are what phones accept: chain, names, addresses, serverAuth, 397 days', async () => {
  const d = dir();
  const c = ensureLanCerts(d, { names: ['box.local', 'fraymus.lan'], ips: ['192.168.1.20', 'fd00::20'], now: NOW });
  const ca = new X509Certificate(c.caPem);
  const leaf = new X509Certificate(c.cert);
  assert.ok(ca.ca && !leaf.ca);
  assert.ok(leaf.checkIssued(ca) && leaf.verify(ca.publicKey));
  assert.equal(leaf.checkHost('box.local'), 'box.local');
  assert.equal(leaf.checkHost('fraymus.lan'), 'fraymus.lan');
  assert.equal(leaf.checkIP('192.168.1.20'), '192.168.1.20');
  assert.equal(leaf.checkHost('example.com'), undefined);
  assert.deepEqual(leaf.keyUsage, ['1.3.6.1.5.5.7.3.1']);
  assert.equal((Date.parse(leaf.validTo) - NOW) / 86_400_000, 397);
  assert.ok(Date.parse(ca.validTo) - NOW > 9 * 365 * 86_400_000);
  assert.deepEqual(subjectOf(Buffer.from(leaf.raw)).length > 0, true);
  assert.equal(leaf.issuer, ca.subject);
  assert.match(c.caFingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  // A real TLS handshake trusting only the box's CA, by name and by address.
  assert.equal(await handshake(c.cert, c.key, c.caPem, { servername: 'box.local' }), 'hello');
  assert.equal(await handshake(c.cert, c.key, c.caPem, { checkIp: '192.168.1.20' }), 'hello');
  await assert.rejects(handshake(c.cert, c.key, c.caPem, { servername: 'other.local' }), /not for other.local/);
  // Keys are readable by the core's user only.
  assert.equal(statSync(join(d, 'ca.key')).mode & 0o777, 0o600);
  assert.equal(statSync(join(d, 'server.key')).mode & 0o777, 0o600);
  assert.equal(statSync(d).mode & 0o777, 0o700);
});

test('the CA cannot vouch for anything but the box: a certificate it signs for another site or a public address is refused', async () => {
  const d = dir();
  const c = ensureLanCerts(d, { names: ['box.local'], ips: [], now: NOW });
  const ca = { certPem: c.caPem, keyPem: readFileSync(join(d, 'ca.key'), 'utf8') };
  // Pretend the CA key leaked and someone signs for a bank and for a public address.
  const bank = makeLeaf({ ca, names: ['bank.example'], ips: [], now: NOW });
  await assert.rejects(handshake(bank.certPem + c.caPem, bank.keyPem, c.caPem, { servername: 'bank.example' }), /name constraint|permitted/i);
  const pub = makeLeaf({ ca, names: [], ips: ['8.8.8.8'], now: NOW });
  await assert.rejects(handshake(pub.certPem + c.caPem, pub.keyPem, c.caPem, { checkIp: '8.8.8.8' }), /name constraint|permitted/i);
  // A subdomain of the box's name is allowed.
  const sub = makeLeaf({ ca, names: ['apps.box.local'], ips: [], now: NOW });
  assert.equal(await handshake(sub.certPem + c.caPem, sub.keyPem, c.caPem, { servername: 'apps.box.local' }), 'hello');
});

test('the CA is kept; the server certificate is made again only when it has to be', () => {
  const d = dir();
  const first = ensureLanCerts(d, { names: ['box.local'], ips: ['192.168.1.20'], now: NOW });
  assert.ok(first.renewed);
  const same = ensureLanCerts(d, { names: ['box.local'], ips: ['192.168.1.20'], now: NOW + 86_400_000 });
  assert.equal(same.renewed, false);
  assert.equal(same.cert, first.cert);
  // The box got a new address from the router: new server certificate, same CA (phones keep working).
  const moved = ensureLanCerts(d, { names: ['box.local'], ips: ['192.168.1.33'], now: NOW + 2 * 86_400_000 });
  assert.ok(moved.renewed);
  assert.equal(moved.caFingerprint, first.caFingerprint);
  assert.equal(new X509Certificate(moved.cert).checkIP('192.168.1.33'), '192.168.1.33');
  // Within 30 days of expiring: renewed.
  const late = ensureLanCerts(d, { names: ['box.local'], ips: ['192.168.1.33'], now: NOW + 370 * 86_400_000 });
  assert.ok(late.renewed);
  // A name the CA was not made for is left out, with the way to add it.
  const extra = ensureLanCerts(d, { names: ['box.local', 'kitchen.lan'], ips: ['192.168.1.33'], now: NOW + 371 * 86_400_000 });
  assert.deepEqual(extra.names, ['box.local']);
  assert.match(extra.warnings[0], /kitchen\.lan is left out.*new-ca/);
  // new-ca: a different CA that covers the new name.
  const fresh = ensureLanCerts(d, { names: ['box.local', 'kitchen.lan'], ips: ['192.168.1.33'], now: NOW + 372 * 86_400_000, newCa: true });
  assert.notEqual(fresh.caFingerprint, first.caFingerprint);
  assert.deepEqual(fresh.names, ['box.local', 'kitchen.lan']);
});

test('refuses what a phone would refuse or what the CA must not cover', () => {
  assert.throws(() => ensureLanCerts(dir(), { names: ['my_box.local'], ips: [], now: NOW }), /Not a usable name/);
  assert.throws(() => ensureLanCerts(dir(), { names: ['box'], ips: [], now: NOW }), /Not a usable name/);
  assert.throws(() => ensureLanCerts(dir(), { names: ['box.local'], ips: ['8.8.8.8'], now: NOW }), /not a private network address/);
  assert.throws(() => ensureLanCerts(dir(), { names: [], ips: ['192.168.1.2'], now: NOW }), /at least one name/);
});
