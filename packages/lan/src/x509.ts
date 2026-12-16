// The box's own certificate authority and its HTTPS certificate (ECDSA P-256, SHA-256).
//
// A phone trusts the box only after its owner installs this CA on it, so the CA is fenced in
// with name constraints: it can vouch for the box's own names and for private network addresses,
// and for nothing else. If its key ever leaked, it still could not impersonate a bank or any
// other site on the phone. The server certificate follows what Apple and Chrome require of a
// certificate under a CA the user installed: names in subjectAltName, serverAuth, at most 397 days.

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, X509Certificate, type KeyObject } from 'node:crypto';
import { isIP } from 'node:net';
import { bitBytes, bool, explicit, implicit, int, namedBits, octets, oid, seq, set, time, uint, utf8 } from './der.ts';

const OID = {
  ecdsaSha256: '1.2.840.10045.4.3.2',
  commonName: '2.5.4.3',
  organization: '2.5.4.10',
  subjectKeyId: '2.5.29.14',
  keyUsage: '2.5.29.15',
  subjectAltName: '2.5.29.17',
  basicConstraints: '2.5.29.19',
  nameConstraints: '2.5.29.30',
  authorityKeyId: '2.5.29.35',
  extKeyUsage: '2.5.29.37',
  serverAuth: '1.3.6.1.5.5.7.3.1',
};

const DAY = 24 * 60 * 60_000;
/** Apple's limit for server certificates is 398 days; one day short of it leaves room for clock skew. */
export const LEAF_DAYS = 397;
export const CA_YEARS = 10;

/** Address ranges a box on a home or office network can have: RFC 1918, carrier-grade NAT (Tailscale), link-local, IPv6 ULA. */
export const PRIVATE_RANGES: readonly string[] = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16', 'fc00::/7', 'fe80::/10'];

/** A DNS name the box may answer to: letters, digits and hyphens in dot-separated labels, lower case. */
export function validName(name: string): boolean {
  if (name.length > 253 || name !== name.toLowerCase()) return false;
  const labels = name.split('.');
  return labels.length >= 2 && labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l));
}

export function ipBytes(ip: string): Buffer {
  const v = isIP(ip);
  if (v === 4) return Buffer.from(ip.split('.').map(Number));
  if (v === 6) {
    // Expand :: and any trailing dotted quad.
    let text = ip;
    const quad = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
    if (quad) {
      const b = quad[1].split('.').map(Number);
      text = text.slice(0, -quad[1].length) + `${((b[0] << 8) | b[1]).toString(16)}:${((b[2] << 8) | b[3]).toString(16)}`;
    }
    const [head, tail] = text.includes('::') ? text.split('::') : [text, null];
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    const groups = tail === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
    const out = Buffer.alloc(16);
    groups.forEach((g, i) => out.writeUInt16BE(parseInt(g || '0', 16), i * 2));
    return out;
  }
  throw new Error(`Not an IP address: ${ip}`);
}

/** "192.168.0.0/16" as GeneralName iPAddress: address bytes then mask bytes. */
export function cidrBytes(cidr: string): Buffer {
  const [addr, bitsText] = cidr.split('/');
  const a = ipBytes(addr);
  const bits = Number(bitsText);
  if (!Number.isInteger(bits) || bits < 0 || bits > a.length * 8) throw new Error(`Not a range: ${cidr}`);
  const mask = Buffer.alloc(a.length);
  for (let i = 0; i < bits; i++) mask[i >> 3] |= 0x80 >> i % 8;
  return Buffer.concat([a, mask]);
}

/** Is this address inside one of the private ranges? */
export function isPrivateIp(ip: string): boolean {
  if (!isIP(ip)) return false;
  const a = ipBytes(ip);
  return PRIVATE_RANGES.some((r) => {
    const rb = cidrBytes(r);
    if (rb.length !== a.length * 2) return false;
    for (let i = 0; i < a.length; i++) if ((a[i] & rb[a.length + i]) !== rb[i]) return false;
    return true;
  });
}

const name = (cn: string) => seq(set(seq(oid(OID.organization), utf8('Fraymus'))), set(seq(oid(OID.commonName), utf8(cn))));
const ext = (id: string, critical: boolean, der: Buffer) => seq(oid(id), ...(critical ? [bool(true)] : []), octets(der));
const algorithm = seq(oid(OID.ecdsaSha256));

function spki(key: KeyObject): Buffer {
  return key.export({ type: 'spki', format: 'der' });
}
/** The key identifier: SHA-1 of the public key's bits (RFC 5280 4.2.1.2, method 1). */
function keyId(key: KeyObject): Buffer {
  const der = spki(key);
  return createHash('sha1').update(der.subarray(der.length - 65)).digest(); // the uncompressed P-256 point
}

function serial(): Buffer {
  const b = randomBytes(16);
  b[0] &= 0x7f;
  if (b[0] === 0) b[0] = 1;
  return uint(b);
}

function certificate(tbs: Buffer, issuerKey: KeyObject): Buffer {
  const sig = sign('sha256', tbs, { key: issuerKey, dsaEncoding: 'der' });
  return seq(tbs, algorithm, bitBytes(sig));
}

const pem = (der: Buffer) => `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;

export type Issued = { certPem: string; certDer: Buffer; keyPem: string };

export function newKey() {
  return generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
}

/**
 * The box's CA: valid for CA_YEARS, may sign server certificates only (pathlen 0), and only for
 * `names` (and their subdomains) and the private address ranges.
 */
export function makeCa(opts: { label: string; names: readonly string[]; now: number; key?: KeyObject }): Issued {
  for (const n of opts.names) if (!validName(n)) throw new Error(`Not a usable name for the box: ${JSON.stringify(n)}`);
  const key = opts.key ?? newKey();
  const pub = createPublicKey(key);
  const subject = name(`Fraymus box CA (${opts.label})`);
  const permitted = seq(
    ...opts.names.map((n) => seq(implicit(2, Buffer.from(n, 'ascii')))),
    ...PRIVATE_RANGES.map((r) => seq(implicit(7, cidrBytes(r)))),
  );
  const tbs = seq(
    explicit(0, int(2)),
    serial(),
    algorithm,
    subject,
    seq(time(opts.now - 60 * 60_000), time(opts.now + CA_YEARS * 365 * DAY)),
    subject,
    spki(pub),
    explicit(3, seq(
      ext(OID.basicConstraints, true, seq(bool(true), int(0))),
      ext(OID.keyUsage, true, namedBits([5, 6])), // keyCertSign, cRLSign
      ext(OID.subjectKeyId, false, octets(keyId(pub))),
      ext(OID.nameConstraints, true, seq(tlv0(permitted))),
    )),
  );
  const der = certificate(tbs, key);
  return { certDer: der, certPem: pem(der), keyPem: key.export({ type: 'pkcs8', format: 'pem' }) as string };
}
/** permittedSubtrees is [0] IMPLICIT GeneralSubtrees: the SEQUENCE's tag becomes a constructed [0]. */
function tlv0(subtrees: Buffer): Buffer {
  const out = Buffer.from(subtrees);
  out[0] = 0xa0;
  return out;
}

/** A server certificate for `names` and `ips`, signed by the CA. */
export function makeLeaf(opts: { ca: { certPem: string; keyPem: string }; names: readonly string[]; ips: readonly string[]; now: number; days?: number; key?: KeyObject }): Issued {
  if (opts.names.length + opts.ips.length === 0) throw new Error('A server certificate needs at least one name or address.');
  for (const n of opts.names) if (!validName(n) && n !== 'localhost') throw new Error(`Not a usable name: ${JSON.stringify(n)}`);
  for (const ip of opts.ips) if (!isIP(ip)) throw new Error(`Not an IP address: ${JSON.stringify(ip)}`);
  const caKey = createPrivateKey(opts.ca.keyPem);
  const caCert = new X509Certificate(opts.ca.certPem);
  const key = opts.key ?? newKey();
  const pub = createPublicKey(key);
  const issuer = Buffer.from(caCert.raw);
  const issuerName = subjectOf(issuer);
  const days = Math.min(opts.days ?? LEAF_DAYS, LEAF_DAYS);
  const tbs = seq(
    explicit(0, int(2)),
    serial(),
    algorithm,
    issuerName,
    seq(time(opts.now - 60 * 60_000), time(opts.now + days * DAY)),
    name(opts.names[0] ?? opts.ips[0]),
    spki(pub),
    explicit(3, seq(
      ext(OID.basicConstraints, true, seq()),
      ext(OID.keyUsage, true, namedBits([0])), // digitalSignature
      ext(OID.extKeyUsage, false, seq(oid(OID.serverAuth))),
      ext(OID.subjectAltName, false, seq(...opts.names.map((n) => implicit(2, Buffer.from(n, 'ascii'))), ...opts.ips.map((ip) => implicit(7, ipBytes(ip))))),
      ext(OID.subjectKeyId, false, octets(keyId(pub))),
      ext(OID.authorityKeyId, false, seq(implicit(0, keyId(createPublicKey(caKey))))),
    )),
  );
  const der = certificate(tbs, caKey);
  return { certDer: der, certPem: pem(der), keyPem: key.export({ type: 'pkcs8', format: 'pem' }) as string };
}

// --- reading our own DER back (only what makeLeaf needs: the CA's subject, byte for byte) ---

function readTlv(buf: Buffer, at: number): { tag: number; start: number; end: number; next: number } {
  const tag = buf[at];
  let len = buf[at + 1];
  let start = at + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[at + 2 + i];
    start += n;
  }
  return { tag, start, end: start + len, next: start + len };
}

/** The subject Name of a certificate, as encoded in it. */
export function subjectOf(certDer: Buffer): Buffer {
  const cert = readTlv(certDer, 0);
  const tbs = readTlv(certDer, cert.start);
  let at = tbs.start;
  const fields: { at: number; next: number; tag: number }[] = [];
  while (at < tbs.end) {
    const f = readTlv(certDer, at);
    fields.push({ at, next: f.next, tag: f.tag });
    at = f.next;
  }
  // [0] version, serial, algorithm, issuer, validity, subject
  const offset = fields[0].tag === 0xa0 ? 1 : 0;
  const subject = fields[offset + 4];
  return certDer.subarray(subject.at, subject.next);
}

export const fingerprint = (certDer: Buffer) => createHash('sha256').update(certDer).digest('hex').toUpperCase().match(/../g)!.join(':');
