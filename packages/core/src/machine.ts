// The Machine page (step 13): this machine's profile, what was detected, and which card GPU apps
// get. The installer decides that for real (it is the one that asks Docker); the core shows both
// views, since the core cannot ask Docker whether the NVIDIA toolkit is there.
//
// Also the context window a model gets here: the original's ContextWindowService, fed from the
// profile and the detected memory (see packages/machine/src/context.ts).

import { safeFetch, type IpClass } from '../../gateway/src/index.ts';
import { contextForModel, describeMachine, type Machine, type ModelShow } from '../../machine/src/index.ts';
import type { InstallerHealth } from '../../installer/src/http.ts';
import { HttpError, type Route } from './http.ts';
import type { AppOps } from './apps.ts';

type FetchFn = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;

export interface MachineState {
  machine: Machine;
  installerHealth: (() => Promise<InstallerHealth>) | null;
  /** Ollama's /api/show for one model, or null when Ollama does not know it. */
  showModel(model: string): Promise<{ show: ModelShow; sizeBytes?: number } | null>;
}

export function createMachineState(opts: {
  machine: Machine;
  apps: AppOps;
  installerHealth?: (() => Promise<InstallerHealth>) | null;
  ollamaUrl?: string;
  classify?: (ip: string) => IpClass;
  fetch?: FetchFn;
}): MachineState {
  const fetchLan: FetchFn = opts.fetch ?? (safeFetch({ network: 'lan', classify: opts.classify }) as FetchFn);
  const ollamaUrl = () => (opts.ollamaUrl ?? (opts.apps.installed('nomad_ollama') ? 'http://nomad_ollama:11434' : 'http://127.0.0.1:11434')).replace(/\/+$/, '');
  return {
    machine: opts.machine,
    installerHealth: opts.installerHealth ?? null,
    async showModel(model) {
      const signal = AbortSignal.timeout(8000);
      const r = await fetchLan(`${ollamaUrl()}/api/show`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model }), signal });
      if (r.status === 404) return null;
      if (!r.ok) throw new HttpError(502, `Ollama answered ${r.status} for /api/show.`);
      const show = (await r.json()) as ModelShow;
      let sizeBytes: number | undefined;
      try {
        const t = await fetchLan(`${ollamaUrl()}/api/tags`, { signal });
        const tags = (await t.json()) as { models?: { name: string; size?: number }[] };
        sizeBytes = tags.models?.find((m) => m.name === model)?.size || undefined;
      } catch {
        sizeBytes = undefined;
      }
      return { show, sizeBytes };
    },
  };
}

export function buildMachineRoutes(s: MachineState): Route[] {
  return [
    {
      method: 'GET', path: '/api/machine', access: 'owner', tag: 'system',
      summary: 'This machine: its profile, the detected GPU, and which card GPU apps get (from the core and from the installer)',
      responses: { '200': 'profile, gpu, accel, notes, ollamaEnv, installer' },
      async handler() {
        let installer: unknown = null;
        if (s.installerHealth) {
          try {
            installer = (await s.installerHealth()).machine ?? { accel: null, notes: ['The installer is older than step 13 and does not report its machine.'] };
          } catch (e) {
            installer = { error: e instanceof Error ? e.message : String(e) };
          }
        }
        return { body: { ...describeMachine(s.machine), installer } };
      },
    },
    {
      method: 'GET', path: '/api/machine/context', access: 'agent', tag: 'system',
      summary: 'The context window a model gets on this machine (?model=name), from the profile, the model and the memory',
      responses: { '200': 'contextWindow, limitedBy, basis', '400': 'No model named', '502': 'Ollama could not be asked' },
      async handler(ctx) {
        const model = ctx.query.get('model')?.trim() ?? '';
        if (!/^[A-Za-z0-9._:/-]{1,120}$/.test(model)) throw new HttpError(400, 'Name a model: ?model=qwen3:14b');
        let found: Awaited<ReturnType<MachineState['showModel']>> = null;
        try {
          found = await s.showModel(model);
        } catch (e) {
          if (e instanceof HttpError) throw e;
          found = null; // Ollama not reachable: budget as the original did for a backend with no metadata
        }
        return { body: contextForModel(s.machine, model, found?.show ?? null, found?.sizeBytes) };
      },
    },
  ];
}
