// Step 16: the box on the local network, and the devices signed in to it.
//
// The core's first listener stays on this machine (plain HTTP on 127.0.0.1). With lan.enabled in
// the machine profile it opens a second one for phones and laptops: HTTPS only, with a server
// certificate from the box's own certificate authority (packages/lan). A device trusts the box once
// its owner installs that CA, after checking its fingerprint against the Devices page here. The
// owner account can still only be made from this machine; everything else is the same core, with
// the same sign-in, CSRF token and Host check.

import { ensureLanCerts, interfaceAddresses, type LanCerts } from '../../lan/src/index.ts';
import { HttpError, type Route } from './http.ts';
import type { Db } from './db.ts';
import type { AnchoredChain } from './anchor.ts';

export interface LanOptions {
  enabled: boolean;
  port: number;
  /** Where to listen. Default 0.0.0.0 (every interface). */
  host?: string;
  names: string[];
  addresses: string[];
  /** Also use this machine's own private addresses (not inside a container). Default true. */
  detectInterfaces?: boolean;
}

export interface LanState {
  options: LanOptions;
  /** The port it listens on (options.port, or the one the system picked for port 0). */
  port: number;
  certs: LanCerts | null;
  /** Host values ("box.local:8443") the LAN listener answers. */
  hosts(): Set<string>;
  /** Make or renew the certificate; true when it changed. */
  refresh(now: number): boolean;
}

export function createLanState(dataDir: string, options: LanOptions, now: number): LanState {
  const dir = `${dataDir}/lan`;
  const state: LanState = {
    options,
    port: options.port,
    certs: null,
    hosts() {
      const out = new Set<string>();
      if (!state.certs) return out;
      for (const n of state.certs.names) out.add(`${n}:${state.port}`);
      for (const ip of state.certs.ips) out.add(`${ip.includes(':') ? new URL(`http://[${ip}]`).hostname : ip}:${state.port}`);
      return out;
    },
    refresh(at) {
      const ips = [...new Set([...options.addresses, ...(options.detectInterfaces === false ? [] : interfaceAddresses())])];
      state.certs = ensureLanCerts(dir, { names: options.names, ips, now: at });
      for (const w of state.certs.warnings) console.warn(w);
      return state.certs.renewed;
    },
  };
  if (options.enabled) state.refresh(now);
  return state;
}

/** Address of the box on the network, as a device would type it. */
const urlFor = (host: string) => `https://${host}`;

export function buildLanRoutes(db: Db, chain: AnchoredChain, lan: LanState): Route[] {
  return [
    {
      method: 'GET', path: '/fraymus-ca.crt', access: 'public', tag: 'devices',
      summary: "The box's certificate authority, to install on a phone or laptop (check its fingerprint on the Devices page first)",
      responses: { '200': 'The CA certificate (DER)', '404': 'The box is not on the local network' },
      handler(ctx) {
        if (!lan.certs) throw new HttpError(404, 'The box is not listening on the local network (lan.enabled in the machine profile).');
        ctx.res.writeHead(200, {
          'content-type': 'application/x-x509-ca-cert',
          'content-disposition': 'attachment; filename="fraymus-ca.crt"',
          'content-length': String(lan.certs.caDer.length),
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
        });
        ctx.res.end(ctx.req.method === 'HEAD' ? undefined : lan.certs.caDer);
        return { handled: true };
      },
    },
    {
      method: 'GET', path: '/api/lan', access: 'owner', tag: 'devices',
      summary: 'The box on the local network: its addresses, and the fingerprint of its certificate authority',
      responses: { '200': 'Whether it is on, where devices reach it, and what to check' },
      handler() {
        const c = lan.certs;
        if (!c) return { body: { enabled: false, port: lan.port } };
        return {
          body: {
            enabled: true,
            port: lan.port,
            urls: [...lan.hosts()].map(urlFor),
            caFingerprint: c.caFingerprint,
            caNames: c.caNames,
            names: c.names,
            addresses: c.ips,
            certificateValidTo: c.validTo,
            warnings: c.warnings,
            caDownload: '/fraymus-ca.crt',
          },
        };
      },
    },
    {
      method: 'GET', path: '/api/sessions', access: 'owner', tag: 'devices',
      summary: 'Signed-in browsers and apps: device, how it reached the box, when it was last seen',
      responses: { '200': 'The sessions, newest first' },
      handler(ctx) {
        const rows = db
          .prepare(
            `SELECT s.token_sha256, s.label, s.via, s.created_at, s.last_seen, s.expires_at, u.username
               FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.expires_at > ? ORDER BY s.created_at DESC`,
          )
          .all(ctx.now) as Array<{ token_sha256: string; label: string | null; via: string; created_at: number; last_seen: number | null; expires_at: number; username: string }>;
        return {
          body: {
            sessions: rows.map((r) => ({
              id: r.token_sha256.slice(0, 16),
              user: r.username,
              device: r.label ?? 'Unknown browser',
              via: r.via,
              signedInAt: new Date(r.created_at).toISOString(),
              lastSeenAt: r.last_seen ? new Date(r.last_seen).toISOString() : null,
              expiresAt: new Date(r.expires_at).toISOString(),
              current: r.token_sha256 === ctx.principal?.sessionHash,
            })),
          },
        };
      },
    },
    {
      method: 'DELETE', path: '/api/sessions/:id', access: 'owner', tag: 'devices',
      summary: 'Sign a device out',
      responses: { '200': 'Signed out', '404': 'No such session' },
      async handler(ctx) {
        if (!/^[0-9a-f]{16}$/.test(ctx.params.id)) throw new HttpError(404, 'No such session.');
        const row = db
          .prepare(`SELECT s.token_sha256, s.label, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE substr(s.token_sha256, 1, 16) = ?`)
          .get(ctx.params.id) as { token_sha256: string; label: string | null; username: string } | undefined;
        if (!row) throw new HttpError(404, 'No such session.');
        db.prepare('DELETE FROM sessions WHERE token_sha256 = ?').run(row.token_sha256);
        await chain.append({ type: 'ACCESS', what: `${row.username} signed out on ${row.label ?? 'a device'} by ${ctx.principal!.name}`, who: ctx.principal!.name });
        return { body: { ok: true, current: row.token_sha256 === ctx.principal?.sessionHash } };
      },
    },
  ];
}
