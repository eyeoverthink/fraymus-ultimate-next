// Serves the web shell (step 11): packages/web/dist, built by `npm run build:web`. Pages are
// pre-rendered HTML; everything else is the built files. Only GET and HEAD, only inside the folder,
// and every page carries a Content-Security-Policy that allows this origin and nothing else.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const PAGE_PATHS = ['/', '/apps', '/library', '/maps', '/chat', '/approvals', '/workspace', '/devices'];

/** The service worker fetches the shell, so its own policy must allow this origin (a worker takes its CSP from its script's response). */
export const WORKER_CSP = "default-src 'self'; frame-ancestors 'none'";

export const WEB_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  // Scott OS and React set inline style attributes; the shadow root carries a <style> element.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

export function webHandler(dir: string) {
  const root = resolve(dir);
  const ready = () => existsSync(join(root, 'index.html'));
  return {
    ready,
    /** true when it answered. */
    serve(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
      if (req.method !== 'GET' && req.method !== 'HEAD') return false;
      if (pathname.startsWith('/api/') || pathname.startsWith('/v1/')) return false;
      if (!ready()) return false;
      let file: string;
      const page = pathname.replace(/\/+$/, '') || '/';
      if (PAGE_PATHS.includes(page)) file = page === '/' ? join(root, 'index.html') : join(root, page.slice(1), 'index.html');
      else {
        let rel: string;
        try {
          rel = decodeURIComponent(pathname);
        } catch {
          return false;
        }
        file = normalize(join(root, rel));
        if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) return false;
      }
      const type = TYPES[extname(file)] ?? 'application/octet-stream';
      const body = readFileSync(file);
      const hashed = file.includes(`${sep}assets${sep}`);
      // The worker and the manifest are checked for updates on every visit.
      res.writeHead(200, {
        'content-type': type,
        'content-length': String(body.length),
        'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
        'cross-origin-opener-policy': 'same-origin',
        'content-security-policy': type.startsWith('text/html') ? WEB_CSP : file === join(root, 'sw.js') ? WORKER_CSP : "default-src 'none'; frame-ancestors 'none'",
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return true;
    },
  };
}
