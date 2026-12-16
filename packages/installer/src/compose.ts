// One app manifest to one Compose project. JSON is valid YAML, so the file is written as JSON.

import type { AppManifest } from '../../contracts/src/types.ts';
import type { ComposeMachine } from '../../machine/src/profile.ts';
import { normalizeStorageRoot } from './guard.ts';

export interface ComposeOptions {
  storageRoot: string;
  /** Docker network every app joins (made by the box's own compose file). */
  network: string;
  planId?: string;
  /**
   * This machine, from its profile and detection (step 13). Without it an nvidia app still gets the
   * NVIDIA reservation (the step 4 behaviour) and an app with gpu "any" runs on the CPU.
   */
  machine?: ComposeMachine;
}

/** ROCm needs the kernel fusion driver and the DRM devices; Docker expands /dev/dri to every card in it. */
export const AMD_DEVICES = ['/dev/kfd:/dev/kfd', '/dev/dri:/dev/dri'];
const NVIDIA_RESERVATION = { resources: { reservations: { devices: [{ driver: 'nvidia', count: 'all', capabilities: ['gpu'] }] } } };

/** What an app gets on this machine: the NVIDIA card, the AMD card through ROCm, or the CPU. */
export function accelFor(m: AppManifest, machine: ComposeMachine | undefined): 'nvidia' | 'amd' | 'cpu' {
  if (!m.gpu) return 'cpu';
  if (!machine) return m.gpu === 'nvidia' ? 'nvidia' : 'cpu';
  if (m.gpu === 'nvidia') return machine.accel === 'nvidia' ? 'nvidia' : 'cpu';
  return machine.accel;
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
  const accel = accelFor(m, opts.machine);
  const envPairs: [string, string][] = m.env.map((e) => [e.name, e.value]);
  // The machine profile's Ollama settings, under whatever the manifest sets itself.
  if (m.tuning === 'ollama') {
    const tuned = { ...(opts.machine?.ollamaEnv ?? {}) };
    if (accel !== 'amd') {
      delete tuned.HSA_OVERRIDE_GFX_VERSION;
      delete tuned.OLLAMA_IGPU_ENABLE;
    }
    for (const [k, v] of Object.entries(tuned)) if (!envPairs.some(([n]) => n === k)) envPairs.push([k, v]);
  }
  const environment = envPairs.length ? Object.fromEntries(envPairs.map(([k, v]) => [k, literal(v)])) : undefined;
  const image = accel === 'amd' && m.gpuImages?.amd ? m.gpuImages.amd : m.image;
  const labels = { 'fraymus.app': m.id, ...(opts.planId ? { 'fraymus.plan': opts.planId } : {}) };

  const service: Record<string, unknown> = {
    image: literal(image),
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
  if (accel === 'nvidia') service.deploy = NVIDIA_RESERVATION;
  if (accel === 'amd') service.devices = AMD_DEVICES;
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
      image: literal(image),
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
