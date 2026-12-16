// Where a provider's calls may go. Each provider declares a network class in its manifest:
//   loopback  this machine only
//   lan       this machine, the local network and Tailscale
//   internet  anywhere public as well
// The check runs when the connection is made (a lookup hook on the socket), so a host name that
// resolves to a different address later can't slip past it. Link-local (where cloud metadata
// services live), multicast and reserved ranges are never reachable.
//
// classifyIp is ported from ai-creation-studio server/hosts.mjs (same ranges).

import net from 'node:net';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';

export type NetworkClass = 'loopback' | 'lan' | 'internet';
export type IpClass = 'loopback' | 'local' | 'public' | 'never';

function v4ToInt(ip: string) {
  return ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
}
function inV4(ip: string, cidr: string) {
  const [base, bits] = cidr.split('/');
  const mask = bits === '0' ? 0 : (~0 << (32 - Number(bits))) >>> 0;
  return (v4ToInt(ip) & mask) === (v4ToInt(base) & mask);
}
const V4_LOCAL = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'];
const V4_NEVER = ['0.0.0.0/8', '169.254.0.0/16', '224.0.0.0/4', '240.0.0.0/4'];

function expandV6(ip: string) {
  const [head, tail] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : [];
  const fill = tail !== undefined ? Array(8 - h.length - t.length).fill('0') : [];
  return [...h, ...fill, ...t].map((p) => parseInt(p || '0', 16));
}

export function classifyIp(ip: string): IpClass {
  const fam = net.isIP(ip);
  if (fam === 4) {
    if (V4_NEVER.some((c) => inV4(ip, c))) return 'never';
    if (inV4(ip, '127.0.0.0/8')) return 'loopback';
    return V4_LOCAL.some((c) => inV4(ip, c)) ? 'local' : 'public';
  }
  if (fam === 6) {
    const lower = ip.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return classifyIp(mapped[1]);
    const w = expandV6(lower);
    if (w.every((x, i) => (i < 7 ? x === 0 : x === 1))) return 'loopback'; // ::1
    if (w.every((x) => x === 0)) return 'never';
    if ((w[0] & 0xffc0) === 0xfe80) return 'never'; // link-local
    if ((w[0] & 0xff00) === 0xff00) return 'never'; // multicast
    if ((w[0] & 0xfe00) === 0xfc00) return 'local'; // unique local, includes Tailscale
    return 'public';
  }
  return 'never';
}

export function allowed(network: NetworkClass, ip: IpClass): boolean {
  if (ip === 'never') return false;
  if (network === 'loopback') return ip === 'loopback';
  if (network === 'lan') return ip === 'loopback' || ip === 'local';
  return true;
}

export class NetworkRefused extends Error {}

export interface SafeFetchOptions {
  network: NetworkClass;
  /** For tests: how an address is classed. */
  classify?: (ip: string) => IpClass;
  maxBytes?: number;
}

/**
 * fetch() for provider code: http and https only, no redirects followed, the provider's network
 * class enforced on every address it connects to, and a cap on the answer's size.
 */
export function safeFetch(opts: SafeFetchOptions) {
  const classify = opts.classify ?? classifyIp;
  const maxBytes = opts.maxBytes ?? 32 * 1024 * 1024;
  return (input: string | URL, init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal } = {}): Promise<Response> =>
    new Promise((resolve, reject) => {
      let url: URL;
      try {
        url = new URL(String(input));
      } catch {
        return reject(new Error('Not a web address.'));
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return reject(new Error('Only http and https addresses.'));
      if (url.username || url.password) return reject(new Error('Put credentials in a header, not the address.'));
      const lookup: net.LookupFunction = (hostname, options, cb) => {
        dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
          if (err) return (cb as (e: Error | null, a: string, f: number) => void)(err, '', 4);
          const list = addresses as dns.LookupAddress[];
          const bad = list.find((a) => !allowed(opts.network, classify(a.address)));
          if (!list.length || bad) {
            const e = new NetworkRefused(`${hostname} (${bad?.address ?? 'no address'}) is outside this provider's network (${opts.network}).`);
            return (cb as (e: Error | null, a: string, f: number) => void)(e, '', 4);
          }
          if ((options as dns.LookupOptions).all) return (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
          (cb as (e: null, a: string, f: number) => void)(null, list[0].address, list[0].family);
        });
      };
      // An address written as an IP skips lookup, so check it here as well.
      const literal = url.hostname.replace(/^\[|\]$/g, '');
      if (net.isIP(literal) && !allowed(opts.network, classify(literal))) {
        return reject(new NetworkRefused(`${literal} is outside this provider's network (${opts.network}).`));
      }
      const mod = url.protocol === 'https:' ? https : http;
      const req = mod.request(url, { method: init.method ?? 'GET', headers: init.headers, lookup, signal: init.signal }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            req.destroy(new Error('The answer is too large.'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          const headers = new Headers();
          for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') headers.set(k, v);
          const status = res.statusCode ?? 502;
          const body = status === 204 || status === 304 ? null : Buffer.concat(chunks);
          resolve(new Response(body, { status, headers }));
        });
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end(init.body);
    });
}
