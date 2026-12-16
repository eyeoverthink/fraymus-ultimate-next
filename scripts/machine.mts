// The machine profile from the command line.
//   npm run machine -- detect                 what this machine has, and which card GPU apps would get
//   npm run machine -- init <file> [--data /var/lib/fraymus] [--storage /opt/fraymus/storage] [--name "mini pc"]
//                                            write a new profile (never over an existing file)
//   npm run machine -- check [file]          check a profile against fraymus-machine/1 and show what it resolves to
// FRAYMUS_MACHINE is the default file for check.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { assertValid } from '../packages/contracts/src/index.ts';
import { DEFAULT_PROFILE, describeMachine, detectGpu, findMachinePaths, loadMachine, resolveMachine, systemProbe } from '../packages/machine/src/index.ts';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};
const print = (v: unknown) => console.log(JSON.stringify(v, null, 2));

if (cmd === 'detect') {
  print(describeMachine(resolveMachine(DEFAULT_PROFILE, detectGpu(systemProbe()))));
} else if (cmd === 'init') {
  const file = rest[0];
  if (!file || file.startsWith('--')) throw new Error('usage: npm run machine -- init <file> [--data dir] [--storage dir] [--name text]');
  if (existsSync(file)) throw new Error(`${file} already exists; edit it, or pick another file.`);
  const profile = {
    schema: 'fraymus-machine/1',
    name: flag('name') ?? DEFAULT_PROFILE.name,
    paths: { data: flag('data') ?? DEFAULT_PROFILE.paths.data, storage: flag('storage') ?? DEFAULT_PROFILE.paths.storage },
    gpu: { ...DEFAULT_PROFILE.gpu },
    ollama: { ...DEFAULT_PROFILE.ollama },
    context: { ...DEFAULT_PROFILE.context },
  };
  assertValid('machine', profile, 'the new profile');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(profile, null, 2) + '\n', { mode: 0o644 });
  const m = loadMachine(file);
  console.log(`Wrote ${file}. GPU apps will run on ${m.decision.accel}.`);
  for (const n of m.decision.notes) console.log(`  ${n}`);
} else if (cmd === 'check') {
  const file = rest[0] ?? process.env.FRAYMUS_MACHINE;
  const m = loadMachine(file);
  const hits = findMachinePaths(JSON.stringify(m.profile, null, 2));
  print(describeMachine(m));
  if (hits.length) {
    console.error(`The profile names a Windows drive or a WSL drive mount: ${hits.map((h) => h.text).join(', ')}. That works only on this one machine.`);
    process.exitCode = 2;
  }
} else {
  console.error('usage: npm run machine -- detect | init <file> [--data dir] [--storage dir] [--name text] | check [file]');
  process.exitCode = 1;
}
