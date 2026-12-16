// One app manifest to one Compose project. JSON is valid YAML, so the file is written as JSON.

import type { AppManifest } from '../../contracts/src/types.ts';
import { normalizeStorageRoot } from './guard.ts';

export interface ComposeOptions {
  storageRoot: string;
  /** Docker network every app joins (made by the box's own compose file). */
  network: string;
  planId?: string;
}

/** Compose reads ${NAME} in values as a variable; $$ is a literal dollar sign. */
const literal = (s: string) => s.replace(/\$/g, '$$$$');

export const projectName = (appId: string) => `fraymus-app-${appId.replace(/[^a-z0-9_-]/g, '-')}`;

/** A stack's private network. Stack members join it instead of the app network. */
export const stackNetwork = (stack: string) => `fraymus-stack-${stack}`;

/** The network an app joins. */
export const networkFor = (m: AppManifest, appNetwork: string) => (m.stack ? stackNetwork(m.stack) : appNetwork);

/** Name of the one-off prepare service in an app's project. */
export const prepareService = (appId: string) => `${appId}-prepare`;

const secs = (n: number) => `${n}s`;

export interface ComposeProject {
  name: string;
  services: Record<string, Record<string, unknown>>;
  networks: Record<string, { external: true; name: string }>;
  configs?: Record<string, { content: string }>;
}

export function manifestToCompose(m: AppManifest, opts: ComposeOptions): ComposeProject {
  const root = normalizeStorageRoot(opts.storageRoot);
  const volumes = m.volumes.map((v) => {
    const src = literal(v.source.split('${storage}').join(root));
    return v.mode ? `${src}:${v.target}:${v.mode}` : `${src}:${v.target}`;
  });
  const environment = m.env.length ? Object.fromEntries(m.env.map((e) => [e.name, literal(e.value)])) : undefined;
  const labels = { 'fraymus.app': m.id, ...(opts.planId ? { 'fraymus.plan': opts.planId } : {}) };

  const service: Record<string, unknown> = {
    image: literal(m.image),
    container_name: m.id,
    restart: m.restart,
    labels,
    networks: ['net'],
  };
  if (m.command) service.command = literal(m.command);
  const published = m.ports.filter((p) => p.host !== null);
  const exposedOnly = m.ports.filter((p) => p.host === null);
  if (published.length) service.ports = published.map((p) => `${p.bind ? `${p.bind}:` : ''}${p.host}:${p.container}/${p.protocol}`);
  if (exposedOnly.length) service.expose = exposedOnly.map((p) => `${p.container}/${p.protocol}`);
  if (volumes.length) service.volumes = volumes;
  if (environment) service.environment = environment;
  const user = m.dockerExtra.container.User;
  if (typeof user === 'string') service.user = literal(user);
  if (m.hostGateway) service.extra_hosts = ['host.docker.internal:host-gateway'];
  if (m.shmSizeMB) service.shm_size = `${m.shmSizeMB}m`;
  if (m.gpu === 'nvidia') {
    service.deploy = { resources: { reservations: { devices: [{ driver: 'nvidia', count: 'all', capabilities: ['gpu'] }] } } };
  }
  if (m.healthcheck) {
    const h = m.healthcheck;
    service.healthcheck = {
      test: h.test.map(literal),
      interval: secs(h.intervalSec),
      timeout: secs(h.timeoutSec),
      retries: h.retries,
      start_period: secs(h.startPeriodSec),
    };
  }

  const project: ComposeProject = {
    name: projectName(m.id),
    services: { [m.id]: service },
    networks: { net: { external: true, name: networkFor(m, opts.network) } },
  };

  if (m.configs?.length) {
    const configs: Record<string, { content: string }> = {};
    service.configs = m.configs.map((c, i) => {
      configs[`c${i}`] = { content: literal(c.content) };
      return { source: `c${i}`, target: c.target, mode: 0o444 };
    });
    project.configs = configs;
  }

  // The prepare step: same image, volumes and env, run to the end before the app starts.
  if (m.prepare) {
    const prep: Record<string, unknown> = {
      image: literal(m.image),
      entrypoint: m.prepare.command.map(literal),
      restart: 'no',
      labels: { ...labels, 'fraymus.prepare': 'true' },
      networks: ['net'],
    };
    if (volumes.length) prep.volumes = volumes;
    if (environment) prep.environment = environment;
    if (m.prepare.user) prep.user = literal(m.prepare.user);
    project.services[prepareService(m.id)] = prep;
    service.depends_on = { [prepareService(m.id)]: { condition: 'service_completed_successfully' } };
  }
  return project;
}
