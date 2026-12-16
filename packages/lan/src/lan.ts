// Keeps the box's CA and HTTPS certificate in <data>/lan/, made once and renewed as needed.
//
// The CA is made the first time the box listens on the local network and is kept for as long as
// its file exists: every phone that trusts it keeps working. The server certificate is cheap and
// is made again whenever the box's addresses change, it gets within 30 days of expiring, or it was
// not signed by the current CA. A name the CA was not made for is left out, with a warning, because
// devices would refuse the certificate otherwise; `npm run lan -- new-ca` makes a CA for the new names.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { X509Certificate, randomBytes } from 'node:crypto';
import { fingerprint, ipBytes, isPrivateIp, makeCa, makeLeaf, validName } from './x509.ts';

const RENEW_MS = 30 * 24 * 60 * 60_000;

export type LanCerts = {
  key: string;
  cert: string;
  /** The CA, for devices to install. */
  caPem: string;
  caDer: Buffer;
  caFingerprint: string;
  /** Names and addresses the CA may vouch for (its name constraints). */
  caNames: string[];
  names: string[];
  ips: string[];
  validTo: string;
  warnings: string[];
  renewed: boolean;
};

function writePrivate(path: string, text: string) {
  const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

/** Private IPv4 and IPv6 addresses of this machine's network interfaces (none inside a container: they would be the container's). */
export function interfaceAddresses(opts: { inContainer?: boolean } = {}): string[] {
  const inContainer = opts.inContainer ?? existsSync('/.dockerenv');
  if (inContainer) return [];
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.internal) continue;
      const ip = a.address.split('%')[0];
      if (isPrivateIp(ip) && !ip.startsWith('fe80:')) out.push(ip);
    }
  }
  return [...new Set(out)];
}

export function ensureLanCerts(dir: string, opts: { names: readonly string[]; ips: readonly string[]; now: number; newCa?: boolean }): LanCerts {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const warnings: string[] = [];
  const names = [...new Set(opts.names.map((n) => n.trim().toLowerCase()).filter(Boolean))];
  for (const n of names) if (!validName(n)) throw new Error(`Not a usable name for the box: ${JSON.stringify(n)} (use something like box.local)`);
  const ips = [...new Set(opts.ips.map((s) => s.trim()).filter(Boolean))];
  for (const ip of ips) if (!isPrivateIp(ip)) throw new Error(`${ip} is not a private network address; the box's CA only vouches for private addresses.`);

  const caCrt = join(dir, 'ca.crt');
  const caKey = join(dir, 'ca.key');
  const caMeta = join(dir, 'ca.json');
  if (opts.newCa || !existsSync(caCrt) || !existsSync(caKey) || !existsSync(caMeta)) {
    if (!names.length) throw new Error('The box needs at least one name (for example box.local) before it can make its certificate authority.');
    const label = new Date(opts.now).toISOString().slice(0, 10) + ' ' + randomBytes(3).toString('hex');
    const ca = makeCa({ label, names, now: opts.now });
    writePrivate(caKey, ca.keyPem);
    writeFileSync(caCrt, ca.certPem, { mode: 0o644 });
    writeFileSync(caMeta, JSON.stringify({ label, names, created: new Date(opts.now).toISOString() }, null, 2) + '\n', { mode: 0o644 });
    for (const f of ['server.crt', 'server.key']) if (existsSync(join(dir, f))) renameSync(join(dir, f), join(dir, `${f}.old`));
  }
  const caPem = readFileSync(caCrt, 'utf8');
  const caKeyPem = readFileSync(caKey, 'utf8');
  const caNames: string[] = JSON.parse(readFileSync(caMeta, 'utf8')).names;
  const ca = new X509Certificate(caPem);

  const covered = (n: string) => caNames.some((c) => n === c || n.endsWith(`.${c}`));
  const leafNames = names.filter((n) => {
    if (covered(n)) return true;
    warnings.push(`${n} is left out of the HTTPS certificate: the box's certificate authority was made for ${caNames.join(', ')}. Run \`npm run lan -- new-ca\` and install the new one on your devices to add it.`);
    return false;
  });
  if (!leafNames.length && !ips.length) throw new Error('No name or address is left for the HTTPS certificate.');

  const srvCrt = join(dir, 'server.crt');
  const srvKey = join(dir, 'server.key');
  let renewed = false;
  const want = [...leafNames.map((n) => `DNS:${n}`), ...ips.map((ip) => `IP:${ipBytes(ip).toString('hex')}`)].sort().join(',');
  let current: X509Certificate | null = null;
  if (existsSync(srvCrt) && existsSync(srvKey)) {
    try {
      current = new X509Certificate(readFileSync(srvCrt, 'utf8'));
    } catch {
      current = null;
    }
  }
  const have = current?.subjectAltName?.split(', ').map(normaliseSan).sort().join(',') ?? '';
  if (!current || have !== want || !current.verify(ca.publicKey) || Date.parse(current.validTo) - opts.now < RENEW_MS) {
    const leaf = makeLeaf({ ca: { certPem: caPem, keyPem: caKeyPem }, names: leafNames, ips, now: opts.now });
    writePrivate(srvKey, leaf.keyPem);
    writeFileSync(srvCrt, leaf.certPem + caPem, { mode: 0o644 }); // the chain: server, then CA
    current = new X509Certificate(leaf.certPem);
    renewed = true;
  }
  return {
    key: readFileSync(srvKey, 'utf8'),
    cert: readFileSync(srvCrt, 'utf8'),
    caPem,
    caDer: Buffer.from(ca.raw),
    caFingerprint: fingerprint(Buffer.from(ca.raw)),
    caNames,
    names: leafNames,
    ips,
    validTo: new Date(Date.parse(current.validTo)).toISOString(),
    warnings,
    renewed,
  };
}

/** Compare SANs by meaning: Node writes IPv6 in full and upper case ("IP Address:FD00:0:0:0:0:0:0:1"). */
function normaliseSan(s: string): string {
  const m = s.match(/^IP Address:(.+)$/);
  return m ? `IP:${ipBytes(m[1]).toString('hex')}` : s;
}
