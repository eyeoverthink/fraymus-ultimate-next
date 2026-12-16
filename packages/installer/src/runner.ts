// Runs docker compose. execFile with an argument list, never a shell, so nothing in a manifest
// can become a command.

import { execFile } from 'node:child_process';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ComposeRunner {
  /** argv after `docker`, e.g. ['compose', '-p', name, '-f', file, 'up', '-d']. */
  run(args: string[]): Promise<RunResult>;
}

export class DockerCli implements ComposeRunner {
  private readonly bin: string;
  private readonly timeoutMs: number;
  constructor(bin = 'docker', timeoutMs = 15 * 60_000) {
    this.bin = bin;
    this.timeoutMs = timeoutMs;
  }
  run(args: string[]): Promise<RunResult> {
    return new Promise((resolve) => {
      // Only what docker needs from the environment; nothing else from the installer's own settings.
      const env: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin' };
      for (const k of ['HOME', 'DOCKER_HOST', 'DOCKER_CONFIG']) if (process.env[k]) env[k] = process.env[k]!;
      execFile(this.bin, args, { timeout: this.timeoutMs, maxBuffer: 8 * 1024 * 1024, env }, (err, stdout, stderr) => {
        const code = err ? (typeof (err as NodeJS.ErrnoException).code === 'number' ? Number((err as NodeJS.ErrnoException).code) : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) || (err && !stderr ? String(err.message) : '') });
      });
    });
  }
}

export const composeArgs = {
  config: (project: string, file: string) => ['compose', '-p', project, '-f', file, 'config', '--quiet'],
  up: (project: string, file: string) => ['compose', '-p', project, '-f', file, 'up', '-d', '--pull', 'missing', '--remove-orphans'],
  start: (project: string, file: string) => ['compose', '-p', project, '-f', file, 'start'],
  stop: (project: string, file: string) => ['compose', '-p', project, '-f', file, 'stop'],
  pull: (project: string, file: string) => ['compose', '-p', project, '-f', file, 'pull', '--quiet'],
  /** Every container of the project, running or not, as JSON. */
  ps: (project: string, file: string) => ['compose', '-p', project, '-f', file, 'ps', '--all', '--format', 'json'],
  logs: (project: string, file: string) => ['compose', '-p', project, '-f', file, 'logs', '--no-color', '--tail', '40'],
  networkInspect: (name: string) => ['network', 'inspect', '--format', '{{.Name}}', name],
  networkCreate: (name: string) => ['network', 'create', '--label', 'fraymus.stack=true', name],
  // No -v: an app's data stays on disk after an uninstall.
  down: (project: string, file: string) => ['compose', '-p', project, '-f', file, 'down', '--remove-orphans'],
};
