// Step 10 live check: the port of fraymus-spine/clients/verify.sh, against your running Hindsight,
// then the same recall through the core.
//
//   FRAYMUS_MEMORY_API_KEY_FILE=… npm run verify:memory -- [--url http://127.0.0.1:8890] [--bank fraymus]
//                                                          [--core http://127.0.0.1:8380 --token-file agent.token]
//
// The key is read from FRAYMUS_MEMORY_API_KEY or FRAYMUS_MEMORY_API_KEY_FILE, never from the command
// line, and never printed. It retains one throwaway marker in the bank, as verify.sh does.
import { readFileSync } from 'node:fs';
import { verifyMemory } from '../packages/memory/src/index.ts';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const key = process.env.FRAYMUS_MEMORY_API_KEY || (process.env.FRAYMUS_MEMORY_API_KEY_FILE ? readFileSync(process.env.FRAYMUS_MEMORY_API_KEY_FILE, 'utf8').trim() : '');
if (!key) {
  console.error('Set FRAYMUS_MEMORY_API_KEY_FILE (or FRAYMUS_MEMORY_API_KEY) to the HINDSIGHT_API_KEY the core made for the spine stack.');
  process.exit(2);
}
const url = opt('url') ?? 'http://127.0.0.1:8890';
const bank = opt('bank') ?? 'fraymus';
const marker = `fraymus-memory verify marker ${Date.now()}`;
const out = await verifyMemory({ url, apiKey: key, bank, marker });
for (const l of out.lines) console.log(`  ${l.ok ? 'pass' : 'FAIL'}  ${l.check}  ${l.detail}`);

let ok = out.ok;
const core = opt('core');
if (core) {
  const tokenFile = opt('token-file');
  const token = tokenFile ? readFileSync(tokenFile, 'utf8').trim() : process.env.FRAYMUS_TOKEN ?? '';
  const res = await fetch(`${core.replace(/\/+$/, '')}/api/memory/recall`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ query: marker }),
  });
  const body = (await res.json().catch(() => ({}))) as { results?: unknown[]; error?: string };
  const hits = body.results?.length ?? 0;
  const pass = res.status === 200 && hits > 0;
  ok &&= pass;
  console.log(`  ${pass ? 'pass' : 'FAIL'}  recall through the core  HTTP ${res.status}, ${hits} hits${body.error ? `, ${body.error}` : ''}`);
}
console.log(ok ? 'memory: PASS' : 'memory: FAIL');
process.exitCode = ok ? 0 : 1;
