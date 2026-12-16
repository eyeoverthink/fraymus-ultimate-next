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

export function manifestToCompose(m: AppManifest, opts: ComposeOptions) {
  const root = normalizeStorageRoot(opts.storageRoot);
  const service: Record<string, unknown> = {
    image: literal(m.image),
    container_name: m.id,
    restart: m.restart,
    labels: { 'fraymus.app': m.id, ...(opts.planId ? { 'fraymus.plan': opts.planId } : {}) },
    networks: ['fraymus_apps'],
  };
  if (m.command) service.command = literal(m.command);
  const published = m.ports.filter((p) => p.host !== null);
  const exposedOnly = m.ports.filter((p) => p.host === null);
  if (published.length) service.ports = published.map((p) => `${p.host}:${p.container}/${p.protocol}`);
  if (exposedOnly.length) service.expose = exposedOnly.map((p) => `${p.container}/${p.protocol}`);
  if (m.volumes.length) {
    service.volumes = m.volumes.map((v) => {
      const src = literal(v.source.split('${storage}').join(root));
      return v.mode ? `${src}:${v.target}:${v.mode}` : `${src}:${v.target}`;
    });
  }
  if (m.env.length) service.environment = Object.fromEntries(m.env.map((e) => [e.name, literal(e.value)]));
  const user = m.dockerExtra.container.User;
  if (typeof user === 'string') service.user = literal(user);
  return {
    name: projectName(m.id),
    services: { [m.id]: service },
    networks: { fraymus_apps: { external: true, name: opts.network } },
  };
}
