// Passwords, sessions, agent tokens and sign-in lockout.

import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import type { Db } from './db.ts';

export type Role = 'guest' | 'agent' | 'owner';
export const ROLE_RANK: Record<Role, number> = { guest: 1, agent: 2, owner: 3 };

export const MIN_PASSWORD_LENGTH = 12;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, keylen: 32, maxmem: 64 * 1024 * 1024 };

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

function scryptAsync(password: string, salt: Buffer, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password, salt, keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: SCRYPT.maxmem }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/** scrypt$N$r$p$salt$hash, all in base64url. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT.keylen);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || Number(n) !== SCRYPT.N || Number(r) !== SCRYPT.r || Number(p) !== SCRYPT.p) return false;
  const expected = Buffer.from(hash, 'base64url');
  const got = await scryptAsync(password, Buffer.from(salt, 'base64url'), expected.length);
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** A fixed hash to check against when the user doesn't exist, so a wrong name takes as long as a wrong password. */
let dummyHash: Promise<string> | null = null;
export function dummyPasswordHash(): Promise<string> {
  return (dummyHash ??= hashPassword(randomBytes(16).toString('hex')));
}

export interface UserRow {
  id: number;
  username: string;
  role: 'owner' | 'guest';
  password_hash: string;
  created_at: number;
}

export interface Principal {
  kind: 'session' | 'token';
  role: Role;
  userId: number | null;
  name: string;
  /** Present for sessions: the token unsafe requests must echo in X-CSRF-Token. */
  csrf?: string;
  sessionHash?: string;
  tokenId?: number;
}

export function createSession(db: Db, userId: number, ttlMs: number, now: number, meta: { label?: string; via?: 'local' | 'lan' } = {}) {
  const token = newToken();
  const csrf = newToken();
  db.prepare('INSERT INTO sessions (token_sha256, user_id, csrf, created_at, expires_at, label, via, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    sha256(token), userId, csrf, now, now + ttlMs, meta.label ?? null, meta.via ?? 'local', now,
  );
  return { token, csrf, expiresAt: now + ttlMs };
}

export function sessionPrincipal(db: Db, token: string, now: number): Principal | null {
  const row = db
    .prepare(
      `SELECT s.token_sha256, s.csrf, s.expires_at, u.id, u.username, u.role
         FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_sha256 = ?`,
    )
    .get(sha256(token)) as { token_sha256: string; csrf: string; expires_at: number; id: number; username: string; role: 'owner' | 'guest' } | undefined;
  if (!row) return null;
  if (row.expires_at <= now) {
    db.prepare('DELETE FROM sessions WHERE token_sha256 = ?').run(row.token_sha256);
    return null;
  }
  // Last seen, for the Devices page; written at most once a minute.
  db.prepare('UPDATE sessions SET last_seen = ? WHERE token_sha256 = ? AND (last_seen IS NULL OR last_seen < ?)').run(now, row.token_sha256, now - 60_000);
  return { kind: 'session', role: row.role, userId: row.id, name: row.username, csrf: row.csrf, sessionHash: row.token_sha256 };
}

export function tokenPrincipal(db: Db, token: string): Principal | null {
  const row = db
    .prepare('SELECT id, name, role FROM api_tokens WHERE token_sha256 = ? AND revoked_at IS NULL')
    .get(sha256(token)) as { id: number; name: string; role: 'agent' } | undefined;
  return row ? { kind: 'token', role: row.role, userId: null, name: `token:${row.name}`, tokenId: row.id } : null;
}

/** Counts failed sign-ins per name and address; after `max` in a row the pair is locked for `lockMs`. */
export class Lockout {
  private failures = new Map<string, { count: number; until: number }>();
  private readonly max: number;
  private readonly lockMs: number;
  constructor(max = 5, lockMs = 15 * 60_000) {
    this.max = max;
    this.lockMs = lockMs;
  }
  private key(name: string, addr: string) {
    return `${name.toLowerCase()}\u0000${addr}`;
  }
  lockedUntil(name: string, addr: string, now: number): number | null {
    const f = this.failures.get(this.key(name, addr));
    return f && f.until > now ? f.until : null;
  }
  fail(name: string, addr: string, now: number): boolean {
    const k = this.key(name, addr);
    const f = this.failures.get(k) ?? { count: 0, until: 0 };
    f.count++;
    if (f.count >= this.max) {
      f.until = now + this.lockMs;
      f.count = 0;
    }
    this.failures.set(k, f);
    return f.until > now;
  }
  succeed(name: string, addr: string) {
    this.failures.delete(this.key(name, addr));
  }
}

/** A short name for the device a browser runs on, from its User-Agent: "iPhone, Safari", "Android, Chrome", "Mac, Firefox". */
export function deviceLabel(userAgent: string | undefined): string {
  const ua = userAgent ?? '';
  const device =
    /iPhone/.test(ua) ? 'iPhone' :
    /iPad/.test(ua) ? 'iPad' :
    /Android/.test(ua) ? 'Android' :
    /Macintosh|Mac OS X/.test(ua) ? 'Mac' :
    /Windows/.test(ua) ? 'Windows' :
    /CrOS/.test(ua) ? 'Chromebook' :
    /Linux/.test(ua) ? 'Linux' : '';
  const browser =
    /Edg\//.test(ua) ? 'Edge' :
    /Firefox\/|FxiOS/.test(ua) ? 'Firefox' :
    /Chrome\/|CriOS/.test(ua) ? 'Chrome' :
    /Safari\//.test(ua) ? 'Safari' :
    /AppleWebKit/.test(ua) ? 'app window' : '';
  const label = [device, browser].filter(Boolean).join(', ');
  return label || (ua ? 'Unknown browser' : 'No browser (a script)');
}
