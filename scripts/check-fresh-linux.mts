// Step 13's check: a fresh Linux machine installs and runs the box with no Windows or WSL drive paths
// anywhere. It does what a new machine does, in a throwaway folder:
//   1. clone this repo's committed HEAD (nothing from the working tree, nothing from this machine's setup)
//   2. npm ci
//   3. write a machine profile with npm run machine -- init, its paths inside the throwaway folder
//   4. start the core from that profile alone, make the owner, and read /api/health and /api/machine
//   5. render every catalog app and stack member for this machine, and have docker compose check them
//   6. read every file the clone, the profile, the core's data folder and the compose files hold, and
//      fail on any Windows drive path or WSL drive mount
//   7. run the clone's own tests (skip with --no-tests)
// Usage: npm run check:fresh [-- --no-tests] [--keep]
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const args = new Set(process.argv.slice(2));
const tmp = mkdtempSync(join(tmpdir(), 'fraymus-fresh-'));
const clone = join(tmp, 'fraymus-ultimate-next');
const results: string[] = [];
const ok = (line: string) => {
  results.push(`PASS ${line}`);
  console.log(`PASS ${line}`);
};
const sh = (cmd: string, argv: string[], cwd = clone, env: NodeJS.ProcessEnv = process.env) =>
  execFileSync(cmd, argv, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => res(port));
    });
  });
}

function walk(dir: string, skip = new Set(['node_modules', '.git'])): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walk(p, skip));
    else if (st.isFile() && st.size < 8 * 1024 * 1024) out.push(p);
  }
  return out;
}

let core: ReturnType<typeof spawn> | null = null;
try {
  // 1. clone
  const head = sh('git', ['rev-parse', '--short', 'HEAD'], repo).trim();
  sh('git', ['-c', 'safe.directory=*', 'clone', '--quiet', '--no-hardlinks', repo, clone], tmp);
  ok(`cloned HEAD ${head} into a fresh folder`);

  // 2. install
  sh('npm', ['ci', '--no-audit', '--no-fund', '--prefer-offline', '--loglevel=error']);
  ok('npm ci');

  // 3. profile
  const etc = join(tmp, 'etc', 'fraymus');
  const profileFile = join(etc, 'machine.json');
  const dataDir = join(tmp, 'var', 'lib', 'fraymus');
  const storage = join(tmp, 'opt', 'fraymus', 'storage');
  const init = sh('node', ['--disable-warning=ExperimentalWarning', 'scripts/machine.mts', 'init', profileFile, '--data', dataDir, '--storage', storage, '--name', 'fresh linux']);
  const accel = /run on (\w+)/.exec(init)?.[1];
  ok(`machine profile written (${relative(tmp, profileFile)}); GPU apps run on ${accel}`);

  // 4. core from the profile alone: no FRAYMUS_DATA_DIR, no FRAYMUS_STORAGE_ROOT
  const port = await freePort();
  const env = { PATH: process.env.PATH, HOME: join(tmp, 'home'), FRAYMUS_MACHINE: profileFile, FRAYMUS_PORT: String(port) } as NodeJS.ProcessEnv;
  mkdirSync(env.HOME!, { recursive: true });
  core = spawn('node', ['--disable-warning=ExperimentalWarning', 'packages/core/src/main.ts'], { cwd: clone, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  core.stdout!.on('data', (c) => (log += c));
  core.stderr!.on('data', (c) => (log += c));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (/listening on/.test(log)) break;
    if (core.exitCode !== null || i > 200) throw new Error(`The core did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  const health = await (await fetch(`${base}/api/health`)).json();
  if (!health.ok) throw new Error('/api/health is not ok');
  const setup = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'a fresh machine password' }) });
  if (setup.status !== 201 && setup.status !== 200) throw new Error(`owner setup answered ${setup.status}`);
  const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0];
  const machine = await (await fetch(`${base}/api/machine`, { headers: { cookie } })).json();
  if (machine.file !== profileFile) throw new Error(`the core read ${machine.file}, not the profile`);
  if (machine.accel !== accel) throw new Error(`the core says ${machine.accel}, the profile check said ${accel}`);
  if (!statSync(join(dataDir, 'core.db'), { throwIfNoEntry: false }) && !readdirSync(dataDir).length) throw new Error('the core wrote nothing in the profile\'s data folder');
  ok(`core started from the profile alone, owner made, /api/machine says ${machine.accel} (${machine.notes.join(' ') || 'no notes'})`);

  // 5. every app and stack member, rendered for this machine
  const composeDir = join(tmp, 'compose');
  mkdirSync(composeDir);
  const render = `
    import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { manifestToCompose } from './packages/installer/src/index.ts';
    import { composeMachine, loadMachine } from './packages/machine/src/index.ts';
    const m = composeMachine(loadMachine(process.argv[1]));
    const apps = readdirSync('catalog/apps').map((f) => JSON.parse(readFileSync(join('catalog/apps', f), 'utf8')));
    const members = readdirSync('catalog/stacks').flatMap((f) => JSON.parse(readFileSync(join('catalog/stacks', f), 'utf8')).members);
    let n = 0;
    for (const a of [...apps, ...members]) {
      if (a.gpu === 'nvidia' && m.accel !== 'nvidia') continue; // the installer refuses these here
      const filled = { ...a, env: a.env.map((e) => ({ ...e, value: e.value.replace(/\\$\\{secret:[A-Z0-9_]+\\}/g, 'x'.repeat(64)) })) };
      writeFileSync(join(process.argv[2], a.id + '.json'), JSON.stringify(manifestToCompose(filled, { storageRoot: process.argv[3], network: 'fraymus_apps', machine: m }), null, 2));
      n++;
    }
    console.log(n);
  `;
  const rendered = Number(sh('node', ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', render, profileFile, composeDir, storage]).trim());
  let composeChecked = 0;
  try {
    sh('docker', ['compose', 'version'], tmp);
    for (const f of readdirSync(composeDir)) {
      sh('docker', ['compose', '-f', join(composeDir, f), 'config', '--quiet'], tmp);
      composeChecked++;
    }
  } catch (e) {
    if (composeChecked) throw e;
  }
  ok(`${rendered} apps and stack members rendered for this machine${composeChecked ? `, docker compose accepted all ${composeChecked}` : ' (docker compose not installed: not checked by it)'}`);

  // 6. scan everything the fresh machine has
  const { findMachinePaths } = await import(join(clone, 'packages/machine/src/portable.ts'));
  const examples = new Set(['packages/machine/test/machine.test.ts', 'packages/contracts/test/contracts.test.ts']);
  const scanned = [...walk(clone).filter((f) => !examples.has(relative(clone, f))), profileFile, ...walk(dataDir), ...walk(composeDir)];
  const hits: string[] = [];
  let text = 0;
  for (const f of scanned) {
    const body = readFileSync(f);
    if (body.includes(0)) continue;
    text++;
    for (const h of findMachinePaths(body.toString('utf8'))) hits.push(`${relative(tmp, f)}:${h.line}: ${h.text}`);
  }
  if (hits.length) throw new Error(`Machine-specific paths found:\n  ${hits.join('\n  ')}`);
  ok(`${text} text files (repo, profile, core data, compose files): no Windows drive path or WSL drive mount`);

  core.kill('SIGTERM');
  core = null;

  // 7. the clone's own tests
  if (!args.has('--no-tests')) {
    const out = sh('npm', ['test', '--silent'], clone, { ...process.env, FRAYMUS_MACHINE: profileFile });
    const pass = /# pass (\d+)/.exec(out)?.[1];
    const fail = /# fail (\d+)/.exec(out)?.[1];
    if (fail !== '0') throw new Error(`npm test in the clone: ${fail} failed`);
    ok(`npm test in the clone: ${pass} pass, 0 fail`);
  }
  console.log(`\nFresh Linux check: ${results.length} of ${results.length} PASS`);
} catch (e) {
  console.error(`FAIL ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  core?.kill('SIGTERM');
  if (args.has('--keep')) console.log(`kept ${tmp}`);
  else rmSync(tmp, { recursive: true, force: true });
}
