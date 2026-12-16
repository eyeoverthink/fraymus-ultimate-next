// Safety checks for what an app may ask Docker for.
//
// Ported from Fraymus Ultimate's admin/app/services/custom_app_guard.ts (Project NOMAD, Apache-2.0).
// Changes: the storage root is passed in instead of read from the environment, and
// evaluateManifest adds checks for a whole fraymus-app/1 manifest (Docker settings the
// installer can't express, ports, names). The bind-mount and image rules are the same.

import { dirname, normalize } from 'node:path';
import type { AppManifest } from '../../contracts/src/types.ts';

export interface GuardEvaluation {
  /** Hard rejections: the install cannot go ahead until these are fixed. */
  blocked: string[];
  /** Warnings: the owner can accept them (the plan's `force`). */
  warnings: string[];
}

/** Absolute host directories that must never be bind-mounted into an app. */
const SYSTEM_BLOCK_PREFIXES = ['/etc', '/proc', '/sys', '/boot', '/dev', '/run', '/var/run'];

/** Registries the curated apps come from; anything else is allowed with a warning. */
const TRUSTED_REGISTRIES = ['docker.io', 'registry-1.docker.io', 'ghcr.io', 'lscr.io', 'quay.io'];

/** Config files are for small settings files, not data. */
export const MAX_CONFIG_BYTES = 128 * 1024;

/** Container settings the installer knows how to pass on. Anything else in dockerExtra is refused. */
const ALLOWED_EXTRA = { hostConfig: [] as string[], container: ['User'] };

function normalizeHostPath(p: string): string {
  return normalize(p).replace(/\/+$/, '') || '/';
}

function isWithin(child: string, ancestor: string): boolean {
  return child === ancestor || child.startsWith(ancestor + '/');
}

export function normalizeStorageRoot(root: string): string {
  return normalize(root).replace(/\/+$/, '');
}

/**
 * Hard-blocks the Docker socket, system directories, and any mount at or above the install
 * tree (the parent of the storage root). Warns on a host path outside the storage root.
 */
export function evaluateBindMounts(volumes: { host_path: string; container_path: string }[], storageRoot: string): GuardEvaluation {
  const blocked: string[] = [];
  const warnings: string[] = [];
  const root = normalizeStorageRoot(storageRoot);
  const installRoot = dirname(root);

  for (const { host_path: hostPath, container_path: containerPath } of volumes) {
    const host = normalizeHostPath(hostPath);
    if (!hostPath.startsWith('/')) {
      blocked.push(`Volume host path "${hostPath}" must be an absolute path.`);
      continue;
    }
    if (!containerPath.startsWith('/')) {
      blocked.push(`Volume container path "${containerPath}" must be an absolute path.`);
      continue;
    }
    // A colon is Docker's bind delimiter: Docker would re-split such a path into a different
    // mount than the one checked here.
    if (hostPath.includes(':') || containerPath.includes(':')) {
      blocked.push(`Volume paths must not contain a colon (":"): "${hostPath}" → "${containerPath}".`);
      continue;
    }
    if (host.endsWith('docker.sock') || /\/docker\.sock$/.test(host)) {
      blocked.push(`Mounting the Docker socket ("${hostPath}") is not allowed — it grants full host control.`);
      continue;
    }
    if (host === '/' || SYSTEM_BLOCK_PREFIXES.some((p) => isWithin(host, p))) {
      blocked.push(`Mounting system directory "${hostPath}" is not allowed.`);
      continue;
    }
    if (host === installRoot || isWithin(installRoot, host)) {
      blocked.push(`Mounting "${hostPath}" would expose the box's own files and is not allowed.`);
      continue;
    }
    if (!isWithin(host, root)) {
      warnings.push(`Volume "${hostPath}" is outside the managed storage root (${root}). Make sure you trust this image with access to that path.`);
    }
  }
  return { blocked, warnings };
}

/** Hard-blocks malformed references; warns on moving tags and registries outside the trusted set. */
export function evaluateImageReference(image: string): GuardEvaluation {
  const blocked: string[] = [];
  const warnings: string[] = [];
  const ref = image.trim();
  if (!ref || /\s/.test(ref) || !/^[\w./:@-]+$/.test(ref)) {
    blocked.push(`"${image}" is not a valid image reference.`);
    return { blocked, warnings };
  }
  const [nameAndTag] = ref.split('@');
  const firstSegment = nameAndTag.split('/')[0];
  const hasRegistryHost = nameAndTag.includes('/') && (firstSegment.includes('.') || firstSegment.includes(':'));
  const registry = hasRegistryHost ? firstSegment.split(':')[0] : 'docker.io';
  if (!TRUSTED_REGISTRIES.includes(registry)) {
    warnings.push(`Image is from "${registry}", which is outside the trusted registries. Only install images you trust.`);
  }
  const remainder = hasRegistryHost ? nameAndTag.slice(firstSegment.length + 1) : nameAndTag;
  const tag = remainder.includes(':') ? remainder.split(':').pop() : undefined;
  const hasDigest = ref.includes('@sha256:');
  if (!hasDigest && (!tag || tag === 'latest')) {
    warnings.push(`Image "${image}" uses a moving tag (${tag ? ':latest' : 'no tag'}). Pin a specific version for reproducible installs.`);
  }
  return { blocked, warnings };
}

export interface ManifestGuardOptions {
  storageRoot: string;
  /** Host ports the box itself uses (core, installer): an app may not take them. */
  reservedPorts?: number[];
}

/** Every check for one manifest, with ${storage} filled in first. */
export function evaluateManifest(m: AppManifest, opts: ManifestGuardOptions): GuardEvaluation {
  const root = normalizeStorageRoot(opts.storageRoot);
  const volumes = m.volumes.map((v) => ({ host_path: v.source.split('${storage}').join(root), container_path: v.target }));
  const bind = evaluateBindMounts(volumes, root);
  const img = evaluateImageReference(m.image);
  const amd = m.gpuImages?.amd ? evaluateImageReference(m.gpuImages.amd) : { blocked: [], warnings: [] };
  const blocked = [...bind.blocked, ...img.blocked, ...amd.blocked];
  const warnings = [...bind.warnings, ...img.warnings, ...amd.warnings];
  if (m.gpuImages?.amd && m.gpu !== 'any') blocked.push('gpuImages is only used with gpu "any".');

  for (const v of m.volumes) {
    if (v.mode !== null && !/^(ro|rw)$/.test(v.mode)) blocked.push(`Volume option "${v.mode}" on ${v.target} is not allowed (only ro or rw).`);
  }
  for (const [part, allowed] of [['hostConfig', ALLOWED_EXTRA.hostConfig], ['container', ALLOWED_EXTRA.container]] as const) {
    for (const key of Object.keys(m.dockerExtra[part])) {
      if (!allowed.includes(key)) blocked.push(`Docker setting ${part}.${key} is not allowed for apps.`);
    }
  }
  const reserved = new Set(opts.reservedPorts ?? []);
  const seen = new Set<string>();
  for (const p of m.ports) {
    if (p.host === null) continue;
    const key = `${p.host}/${p.protocol}`;
    if (seen.has(key)) blocked.push(`Host port ${key} is listed twice.`);
    seen.add(key);
    if (reserved.has(p.host)) blocked.push(`Host port ${p.host} belongs to the box itself.`);
    else if (p.host < 1024) warnings.push(`Host port ${p.host} is a privileged port.`);
  }
  if (m.dependsOn === m.id) blocked.push('An app cannot depend on itself.');

  // The core fills in ${secret:NAME} before it signs; one left over means a secret is missing.
  for (const e of m.env) {
    if (e.value.includes('${secret:')) blocked.push(`Env ${e.name} still refers to a secret that was not filled in.`);
  }
  if (m.healthcheck) {
    const [kind, ...rest] = m.healthcheck.test;
    if (kind !== 'CMD' && kind !== 'CMD-SHELL') blocked.push('A health check starts with CMD or CMD-SHELL.');
    else if (kind === 'CMD-SHELL' && rest.length !== 1) blocked.push('A CMD-SHELL health check has exactly one command line.');
  }
  const targets = new Set<string>();
  let configBytes = 0;
  for (const c of m.configs ?? []) {
    if (c.target.split('/').includes('..')) blocked.push(`Config target ${c.target} must not contain "..".`);
    if (targets.has(c.target)) blocked.push(`Config target ${c.target} is listed twice.`);
    targets.add(c.target);
    configBytes += Buffer.byteLength(c.content);
  }
  if (configBytes > MAX_CONFIG_BYTES) blocked.push(`Config files add up to ${configBytes} bytes; the limit is ${MAX_CONFIG_BYTES}.`);
  if (m.prepare && !m.prepare.command.length) blocked.push('A prepare step needs a command.');
  return { blocked, warnings };
}
