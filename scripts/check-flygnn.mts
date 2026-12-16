// Step 10 live check: flygnn's metrics:serve checks against the installed flygnn, through the core.
//
//   npm run check:flygnn -- --core http://127.0.0.1:8380 --token-file agent.token [--flygnn-dir /path/to/flygnn]
//                           [--direct http://127.0.0.1:4183] [--fresh-seed 42]
//
// An agent token can only read, so this never changes the installed network's learned state; the
// write checks (observe, reinforce) run in the test suite against a throwaway service instead.
// --fresh-seed compares with the bench network built in-process, so only use it on a new service.
import { readFileSync } from 'node:fs';
import { checkFlygnn } from '../packages/memory/src/index.ts';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const core = (opt('core') ?? 'http://127.0.0.1:8380').replace(/\/+$/, '');
const tokenFile = opt('token-file');
const token = tokenFile ? readFileSync(tokenFile, 'utf8').trim() : process.env.FRAYMUS_TOKEN ?? '';
const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

const via = async (tool: string, a: Record<string, unknown> = {}) => {
  const r = await fetch(`${core}/api/flygnn/${tool}`, { method: 'POST', headers: auth, body: JSON.stringify(a) });
  const b = (await r.json().catch(() => ({}))) as { result?: unknown; error?: string };
  return { status: r.status, result: b.result, error: b.error };
};
const directUrl = opt('direct');
const direct = directUrl
  ? async (tool: string, a: Record<string, unknown> = {}) => {
      const r = await fetch(`${directUrl.replace(/\/+$/, '')}/call/${tool}`, { method: 'POST', body: JSON.stringify(a) });
      return { status: r.status, ...((await r.json()) as { result?: unknown; error?: string }) };
    }
  : undefined;
// An agent token can't read /api/memory (owner only), so the tool list comes from flygnn's answers.
const tools = async () => {
  const names: string[] = [];
  for (const t of ['prime', 'associate', 'predict', 'export']) if ((await via(t, t === 'prime' ? { words: ['rain'] } : t === 'export' ? {} : { word: 'rain' })).status === 200) names.push(t);
  for (const t of ['observe', 'reinforce']) if ((await via(t, {})).status === 403) names.push(t); // exists, owner-only
  return { status: 200, names };
};
const seed = opt('fresh-seed');
const out = await checkFlygnn({ call: via, direct, tools, flygnnDir: opt('flygnn-dir'), freshSeed: seed === undefined ? undefined : Number(seed), writes: false });
for (const l of out.lines) console.log(`  ${l.ok ? 'pass' : 'FAIL'}  ${l.check}  ${l.detail}`);
console.log(out.ok ? 'flygnn: PASS' : 'flygnn: FAIL');
process.exitCode = out.ok ? 0 : 1;
