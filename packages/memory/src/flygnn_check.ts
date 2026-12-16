// flygnn's metrics:serve (bench/serve.js, its step 9) pointed at a service that is already
// running, the way the box runs it, instead of servers the bench starts for itself. `call` is how
// this box reaches flygnn (through the core's /api/flygnn routes); `direct` is flygnn itself, so
// the core's answers can be compared with flygnn's own, digit for digit.
//
// With flygnnDir (a checkout of eyeoverthink/flygnn) the learned-state fingerprint and the
// in-process comparison use flygnn's own code; nothing of it is copied here.

import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

export const SERVE_TARGETS = { maxMedianMs: 20, latencyCalls: 300, warmup: 30, concurrent: 300 };

type Call = (tool: string, args?: Record<string, unknown>) => Promise<{ status: number; result?: any; error?: string }>;
export type CheckLine = { check: string; ok: boolean; detail: string };

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

export async function checkFlygnn(opts: { call: Call; direct?: Call; tools: () => Promise<{ status: number; names: string[] }>; flygnnDir?: string; freshSeed?: number; writes?: boolean }) {
  const lines: CheckLine[] = [];
  const add = (check: string, ok: boolean, detail = '') => lines.push({ check, ok, detail });
  const fly = opts.flygnnDir
    ? {
        net: await import(pathToFileURL(join(opts.flygnnDir, 'src/flygnn.js')).href),
        svc: await import(pathToFileURL(join(opts.flygnnDir, 'src/service.js')).href),
      }
    : null;
  const fingerprint = async () => {
    const r = await opts.call('export');
    return fly ? (fly.svc.learnedFingerprint(fly.net.FlyGNN.importState(r.result)) as string) : null;
  };

  const t = await opts.tools();
  const want = ['prime', 'associate', 'predict', 'observe', 'reinforce', 'export'];
  add('the service lists its six tools', t.status === 200 && want.every((w) => t.names.includes(w)), t.names.join(', '));

  const a = await opts.call('associate', { word: 'rain' });
  add('associate("rain") answers', a.status === 200 && typeof a.result?.own === 'number', a.error ?? `own ${a.result?.own?.toFixed?.(3)}`);
  if (opts.direct) {
    const d = await opts.direct('associate', { word: 'rain' });
    add('through the box, identical to flygnn itself, every digit', JSON.stringify(d.result) === JSON.stringify(a.result));
  }
  if (fly && opts.freshSeed !== undefined) {
    const local = new fly.svc.FlyService(fly.svc.benchNetwork(opts.freshSeed)).call('associate', { word: 'rain' });
    const top = (a.result?.ranking ?? []).slice(0, 3).map((r: any) => `${r.word} ${r.readout.toFixed(3)}`).join(', ');
    add(`seed ${opts.freshSeed}: identical to the bench network built in-process`, JSON.stringify(local) === JSON.stringify(a.result), `top 3: ${top}`);
  }

  for (let i = 0; i < SERVE_TARGETS.warmup; i++) await opts.call('associate', { word: 'rain' });
  const times: number[] = [];
  for (let i = 0; i < SERVE_TARGETS.latencyCalls; i++) {
    const s = performance.now();
    await opts.call('associate', { word: 'rain' });
    times.push(performance.now() - s);
  }
  add(`median associate latency through the box < ${SERVE_TARGETS.maxMedianMs} ms`, median(times) < SERVE_TARGETS.maxMedianMs, `median ${median(times).toFixed(2)} ms over ${times.length} calls`);

  const fp0 = await fingerprint();
  const before = JSON.stringify((await opts.call('associate', { word: 'rain' })).result);
  const jobs: Array<Promise<{ status: number; result?: any }>> = [];
  for (let i = 0; i < SERVE_TARGETS.concurrent; i++) {
    const pick = i % 6;
    if (pick < 2) jobs.push(opts.call('associate', { word: 'rain' }));
    else if (pick < 4) jobs.push(opts.call('predict', { word: ['rain', 'fire', 'hand'][i % 3] }));
    else if (pick === 4) jobs.push(opts.call('prime', { words: ['storm', 'fire'] }));
    else jobs.push(opts.call('export'));
  }
  const out = await Promise.all(jobs);
  const assoc = out.filter((_, i) => i % 6 < 2).map((o) => JSON.stringify(o.result));
  add(`${SERVE_TARGETS.concurrent} reads at once all answered 200`, out.every((o) => o.status === 200), `${out.length} answers`);
  add('every associate("rain") answer identical', assoc.every((x) => x === before), `${assoc.length} answers`);
  const fp1 = await fingerprint();
  if (fp0 !== null) add('learned state unchanged by the reads (flygnn\'s own fingerprint)', fp0 === fp1, fp0.slice(0, 12));

  if (opts.writes) {
    for (let i = 0; i < 20; i++) {
      await opts.call('reinforce', { word: 'rain', reward: 0.2 });
      await opts.call('observe', { from: 'rain', to: 'wet' });
    }
    const p = await opts.call('predict', { word: 'rain', k: 1 });
    add('prediction learned through observe', p.result?.next?.[0]?.word === 'wet', `P(wet | rain) ${p.result?.next?.[0]?.p?.toFixed?.(3)}`);
    const after = JSON.stringify((await opts.call('associate', { word: 'rain' })).result);
    add('learning moved rain\'s readout', after !== before);
    if (fly) add('learned state changed only by the writes', (await fingerprint()) !== fp1);
  }
  return { ok: lines.every((l) => l.ok), lines };
}
