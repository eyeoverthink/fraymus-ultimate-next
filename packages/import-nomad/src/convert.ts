// Seed row <-> fraymus-app/1 manifest. The two directions must round-trip with no differences;
// the step 1 test checks that for every built-in app.

import type { AppManifest, AppOrigin, AppPort, AppUi, AppVolume, RestartPolicy } from '../../contracts/src/types.ts';
import type { SeedRow } from './extract.ts';

const RESTART: readonly RestartPolicy[] = ['no', 'always', 'unless-stopped', 'on-failure'];

type DockerConfig = {
  HostConfig?: {
    RestartPolicy?: { Name: string };
    Binds?: string[];
    PortBindings?: Record<string, { HostPort: string }[]>;
    [k: string]: unknown;
  };
  ExposedPorts?: Record<string, Record<string, never>>;
  Env?: string[];
  [k: string]: unknown;
};

function fail(row: string, msg: string): never {
  throw new Error(`${row}: ${msg}`);
}

function parseUi(row: string, ui: string | null): AppUi {
  if (ui === null) return null;
  if (/^\d+$/.test(ui)) return { port: Number(ui), https: false };
  const https = /^https:(\d+)$/.exec(ui);
  if (https) return { port: Number(https[1]), https: true };
  if (ui.startsWith('/')) return { path: ui };
  fail(row, `ui_location "${ui}" is not a port, https:port or /path`);
}

function uiToRow(ui: AppUi): string | null {
  if (ui === null) return null;
  if ('path' in ui) return ui.path;
  return ui.https ? `https:${ui.port}` : String(ui.port);
}

function parseBind(row: string, bind: string): AppVolume {
  const parts = bind.split(':');
  if (parts.length < 2 || parts.length > 3) fail(row, `bind "${bind}" is not source:target[:mode]`);
  return { source: parts[0], target: parts[1], mode: parts[2] ?? null };
}

function bindToRow(v: AppVolume): string {
  return v.mode === null ? `${v.source}:${v.target}` : `${v.source}:${v.target}:${v.mode}`;
}

function parsePorts(row: string, cfg: DockerConfig): AppPort[] {
  const exposed = Object.keys(cfg.ExposedPorts ?? {});
  const bindings = cfg.HostConfig?.PortBindings ?? {};
  for (const key of Object.keys(bindings)) {
    if (!exposed.includes(key)) fail(row, `port ${key} is published but not exposed`);
  }
  return exposed.map((key) => {
    const m = /^(\d+)\/(tcp|udp)$/.exec(key);
    if (!m) fail(row, `port key "${key}" is not number/protocol`);
    const b = bindings[key];
    let host: number | null = null;
    if (b) {
      if (b.length !== 1 || Object.keys(b[0]).join() !== 'HostPort' || !/^\d+$/.test(b[0].HostPort)) {
        fail(row, `port ${key} has a binding this schema can't hold: ${JSON.stringify(b)}`);
      }
      host = Number(b[0].HostPort);
    }
    return { container: Number(m[1]), protocol: m[2] as 'tcp' | 'udp', host };
  });
}

function parseEnv(row: string, env: string[] | undefined) {
  return (env ?? []).map((pair) => {
    const i = pair.indexOf('=');
    if (i <= 0) fail(row, `env entry "${pair}" has no name=value`);
    return { name: pair.slice(0, i), value: pair.slice(i + 1) };
  });
}

/** One seeder row to a manifest. Throws if the row holds something the manifest can't keep exactly. */
export function rowToManifest(row: SeedRow, origin?: AppOrigin): AppManifest {
  const id = row.service_name;
  if (row.installed !== false || row.installation_status !== 'idle' || row.is_custom !== false) {
    fail(id, 'a built-in seed row must start uninstalled, idle and not custom');
  }
  const cfg: DockerConfig = row.container_config === null ? {} : JSON.parse(row.container_config);
  const { HostConfig = {}, ExposedPorts, Env, ...containerRest } = cfg;
  const { RestartPolicy: rp, Binds, PortBindings, ...hostRest } = HostConfig;
  void ExposedPorts; void PortBindings; void Env;
  let restart: RestartPolicy = 'no';
  if (rp !== undefined) {
    if (Object.keys(rp).join() !== 'Name' || !RESTART.includes(rp.Name as RestartPolicy)) fail(id, `restart policy ${JSON.stringify(rp)}`);
    restart = rp.Name as RestartPolicy;
  }
  let requirements: AppManifest['requirements'] = null;
  if (row.metadata !== undefined && row.metadata !== null) {
    const meta = JSON.parse(row.metadata);
    if (Object.keys(meta).sort().join() !== 'minDiskMB,minMemoryMB') fail(id, `metadata ${row.metadata} has fields this schema can't hold`);
    requirements = { minMemoryMB: meta.minMemoryMB, minDiskMB: meta.minDiskMB };
  }
  const manifest: AppManifest = {
    schema: 'fraymus-app/1',
    id,
    name: row.friendly_name ?? fail(id, 'no friendly_name'),
    description: row.description,
    poweredBy: row.powered_by,
    category: row.category,
    icon: row.icon,
    order: row.display_order,
    sourceRepo: row.source_repo,
    image: row.container_image,
    command: row.container_command,
    role: row.is_dependency_service ? 'dependency' : 'app',
    dependsOn: row.depends_on,
    restart,
    ports: parsePorts(id, cfg),
    volumes: (Binds ?? []).map((b) => parseBind(id, b)),
    env: parseEnv(id, Env),
    ui: parseUi(id, row.ui_location),
    requirements,
    dockerExtra: { hostConfig: hostRest, container: containerRest },
  };
  if (origin) manifest.origin = origin;
  return manifest;
}

export interface RowOptions {
  /** Storage root to put in place of ${storage}. Leave out to keep the token, as the seeder fixture does. */
  storage?: string;
}

/** A manifest back to the row the seeder would write, with container_config as a JSON string. */
export function manifestToRow(m: AppManifest, opts: RowOptions = {}): SeedRow {
  const fill = (s: string) => (opts.storage === undefined ? s : s.split('${storage}').join(opts.storage));
  const hostConfig: Record<string, unknown> = {};
  if (m.restart !== 'no') hostConfig.RestartPolicy = { Name: m.restart };
  if (m.volumes.length) hostConfig.Binds = m.volumes.map((v) => fill(bindToRow(v)));
  const published = m.ports.filter((p) => p.host !== null);
  if (published.length) {
    hostConfig.PortBindings = Object.fromEntries(published.map((p) => [`${p.container}/${p.protocol}`, [{ HostPort: String(p.host) }]]));
  }
  Object.assign(hostConfig, m.dockerExtra.hostConfig);
  const config: Record<string, unknown> = { HostConfig: hostConfig };
  if (m.ports.length) config.ExposedPorts = Object.fromEntries(m.ports.map((p) => [`${p.container}/${p.protocol}`, {}]));
  if (m.env.length) config.Env = m.env.map((e) => `${e.name}=${e.value}`);
  Object.assign(config, m.dockerExtra.container);
  const row: SeedRow = {
    service_name: m.id,
    friendly_name: m.name,
    powered_by: m.poweredBy ?? null,
    display_order: m.order ?? null,
    description: m.description ?? null,
    icon: m.icon ?? null,
    container_image: m.image,
    source_repo: m.sourceRepo ?? null,
    container_command: m.command ?? null,
    container_config: JSON.stringify(config),
    ui_location: uiToRow(m.ui),
    installed: false,
    installation_status: 'idle',
    is_dependency_service: m.role === 'dependency',
    is_custom: false,
    category: m.category ?? null,
    depends_on: m.dependsOn,
  };
  if (m.requirements) row.metadata = JSON.stringify({ minMemoryMB: m.requirements.minMemoryMB, minDiskMB: m.requirements.minDiskMB });
  return row;
}

export interface RowDifference {
  app: string;
  field: string;
  original: unknown;
  roundTrip: unknown;
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]));
  }
  return v;
}

/**
 * Field-by-field comparison. JSON fields (container_config, metadata) are compared by value with
 * object keys sorted, because key order in a Docker create body has no meaning. Array order is kept.
 */
export function diffRows(original: SeedRow, roundTrip: SeedRow): RowDifference[] {
  const out: RowDifference[] = [];
  const keys = new Set([...Object.keys(original), ...Object.keys(roundTrip)]) as Set<keyof SeedRow>;
  for (const k of keys) {
    let a: unknown = original[k];
    let b: unknown = roundTrip[k];
    if ((k === 'container_config' || k === 'metadata') && typeof a === 'string' && typeof b === 'string') {
      a = JSON.stringify(canonical(JSON.parse(a)));
      b = JSON.stringify(canonical(JSON.parse(b)));
    }
    if (a !== b) out.push({ app: original.service_name, field: k, original: original[k], roundTrip: roundTrip[k] });
  }
  return out;
}
