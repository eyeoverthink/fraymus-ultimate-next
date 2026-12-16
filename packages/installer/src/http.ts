// The installer's only door: POST /v1/plans with a signed plan, over a Unix socket the core
// shares with it. The socket file is mode 600. There is no other way in.

import { createServer, type Server } from 'node:http';
import { chmodSync, chownSync, existsSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import type { SignedPlan } from '../../contracts/src/types.ts';
import type { PlanOutcome } from './service.ts';
import type { Installer } from './service.ts';

const MAX_BODY = 256 * 1024;

/** What the installer says about itself on GET /v1/health: which card GPU apps get here, and why. */
export interface InstallerHealth {
  ok: true;
  machine?: { accel: 'nvidia' | 'amd' | 'cpu'; notes: string[] };
}

export function createInstallerServer(installer: Installer, health: InstallerHealth = { ok: true }): Server {
  const server = createServer(async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === 'GET' && req.url === '/v1/health') return reply(200, health);
      if (req.method !== 'POST' || req.url !== '/v1/plans') return reply(404, { error: 'Not found.' });
      if ((req.headers['content-type'] ?? '').split(';')[0].trim() !== 'application/json') return reply(415, { error: 'Send JSON.' });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of req) {
        size += (c as Buffer).length;
        if (size > MAX_BODY) return reply(413, { error: 'The plan is too large.' });
        chunks.push(c as Buffer);
      }
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return reply(400, { error: 'Not valid JSON.' });
      }
      const out = await installer.execute(body);
      reply(out.status === 'refused' ? 403 : out.ok ? 200 : 502, out);
    } catch (e) {
      console.error(e);
      reply(500, { error: 'The installer hit an error. The details are in its log.' });
    }
  });
  // A plan can take many minutes (a big image pull). Only the core, on a private socket, can connect.
  server.requestTimeout = 0;
  server.timeout = 0;
  return server;
}

/** Listens on a Unix socket, mode 600, optionally handed to the core's user (uid, gid). */
export function listenOnSocket(server: Server, socketPath: string, owner?: { uid: number; gid: number }): Promise<void> {
  if (existsSync(socketPath)) rmSync(socketPath);
  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(socketPath, () => {
      chmodSync(socketPath, 0o600);
      if (owner) chownSync(socketPath, owner.uid, owner.gid);
      ok();
    });
  });
}

/** The core's side: send one signed plan to the installer and get its outcome back. */
export function sendPlan(socketPath: string, signed: SignedPlan): Promise<{ status: number; outcome: PlanOutcome }> {
  const body = JSON.stringify(signed);
  return new Promise((ok, fail) => {
    const req = request(
      { socketPath, path: '/v1/plans', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          try {
            ok({ status: res.statusCode ?? 0, outcome: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
          } catch (e) {
            fail(e);
          }
        });
      },
    );
    req.on('error', fail);
    req.end(body);
  });
}

/** The core's side: ask the installer how it is (and which card GPU apps get). */
export function installerHealth(socketPath: string, timeoutMs = 2000): Promise<InstallerHealth> {
  return new Promise((ok, fail) => {
    const req = request({ socketPath, path: '/v1/health', method: 'GET', timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        try {
          ok(JSON.parse(Buffer.concat(chunks).toString('utf8')) as InstallerHealth);
        } catch (e) {
          fail(e);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('The installer did not answer in time.')));
    req.on('error', fail);
    req.end();
  });
}
