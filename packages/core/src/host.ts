// The Host check, adapted from chandra-fraymus server/local-http.js (allowedHost).
//
// Why: a web page can point a name it owns at 127.0.0.1 (DNS rebinding). The browser then sends
// that page's requests to the core as same-origin, with `Host: <the page's name>:8380`, and from
// this machine, so the loopback-only owner setup would accept them. Checking Origin against Host
// does not help, because the attacker controls both. The core therefore answers only requests
// whose Host names this machine on the core's own port, or a name the owner listed.

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const WILDCARD_BINDS = new Set(['0.0.0.0', '::', '[::]', '']);

/** Normalise one allow-list entry ("box.lan:8380") to lower-case host:port, or null if it is not one. */
export function normaliseHostEntry(entry: string): string | null {
  const parsed = parseHost(entry);
  return parsed && parsed.port ? `${parsed.name}:${parsed.port}` : null;
}

function parseHost(value: string): { name: string; port: number | null } | null {
  const trimmed = value.trim();
  if (!trimmed || /[\s/\\@?#]/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(`http://${trimmed}`);
  } catch {
    return null;
  }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  return { name: url.hostname.toLowerCase(), port: url.port ? Number(url.port) : null };
}

/**
 * Is this Host header one the core answers? Loopback names on the core's own port always are;
 * the address the core is bound to (when it is a single address, not 0.0.0.0) and the owner's
 * allow-list are too. A missing port counts as 80, as browsers send it.
 */
export function hostAllowed(hostHeader: string | undefined, port: number, opts: { boundHost?: string; allowed?: ReadonlySet<string> } = {}): boolean {
  if (typeof hostHeader !== 'string') return false;
  const parsed = parseHost(hostHeader);
  if (!parsed) return false;
  const hostPort = parsed.port ?? 80;
  if (LOOPBACK_NAMES.has(parsed.name) && hostPort === port) return true;
  const bound = (opts.boundHost ?? '').toLowerCase();
  if (!WILDCARD_BINDS.has(bound)) {
    const boundName = bound.includes(':') && !bound.startsWith('[') ? `[${bound}]` : bound;
    if (parsed.name === boundName && hostPort === port) return true;
  }
  return opts.allowed?.has(`${parsed.name}:${hostPort}`) ?? false;
}
