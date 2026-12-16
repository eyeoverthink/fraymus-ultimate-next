// Step 14: deploy/install.sh run twice keeps every byte of data, and asks Docker for nothing that
// deletes. Docker is a stand-in on PATH that records each call and plays the core's part (writing
// its key and database on "up -d core"), so the script runs for real without a Docker daemon.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from '../../contracts/src/index.ts';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const script = join(repo, 'deploy/install.sh');
const text = readFileSync(script, 'utf8');
const code = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

// The stand-in docker: logs argv; "compose ... up -d core" writes what the real core writes first.
const FAKE_DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE_LOG"
case "$*" in
  "compose version") echo "Docker Compose version v2.40.3" ;;
  info) echo ok ;;
  *" up -d core")
    printf '%s|%s\n' "\${FRAYMUS_LAN_ADDRESSES-unset}" "\${FRAYMUS_LAN_BIND-unset}" >> "$FAKE_LOG.lan"
    mkdir -p "$FRAYMUS_HOME/core/keys"
    [ -f "$FRAYMUS_HOME/core/keys/receipts.pub" ] || echo "core-public-key" > "$FRAYMUS_HOME/core/keys/receipts.pub"
    [ -f "$FRAYMUS_HOME/core/core.db" ] || echo "fresh core database" > "$FRAYMUS_HOME/core/core.db" ;;
  *" run --rm --no-deps "*)
    if [ -f "$FRAYMUS_HOME/core/imported" ]; then exit 3; fi
    echo "imported" > "$FRAYMUS_HOME/core/imported" ;;
esac
exit 0
`;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'fraymus-install-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'docker'), FAKE_DOCKER);
  chmodSync(join(bin, 'docker'), 0o755);
  const home = join(dir, 'fraymus');
  const log = join(dir, 'docker.log');
  const run = (...args: string[]) =>
    spawnSync('bash', [script, '--home', home, ...args], {
      encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: log, HOME: dir },
    });
  return { dir, home, log, run };
}

/** Every file under a folder with its sha256 (install.log left out: it is the one file a run adds to). */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (n !== 'install.log') out[relative(root, p)] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(root);
  return out;
}

test('the script parses, deletes nothing, pipes nothing into a shell and never turns debug on', () => {
  execFileSync('bash', ['-n', script]);
  assert.doesNotMatch(code, /(^|[\s;|&(])rm\s/m, 'no rm');
  assert.doesNotMatch(code, /\b(down|prune|volume\s+rm|rmi)\b/, 'no docker command that deletes');
  assert.doesNotMatch(code, /curl[^\n|]*\|\s*(sudo\s+)?(ba)?sh/, 'nothing piped into a shell');
  assert.doesNotMatch(code, /DEBUG|NODE_ENV=development/i, 'debug stays off');
  // Pinned downloads: every base image in the Dockerfile by digest.
  const dockerfile = readFileSync(join(repo, 'Dockerfile'), 'utf8');
  const images = [...dockerfile.matchAll(/^ARG \w+_IMAGE=(\S+)/gm)].map((m) => m[1]);
  assert.equal(images.length, 3);
  for (const i of images) assert.match(i, /@sha256:[0-9a-f]{64}$/, i);
  for (const m of dockerfile.matchAll(/^FROM (\S+)/gm)) assert.match(m[1], /^\$\{\w+_IMAGE\}$|^base$/, `FROM ${m[1]} is not pinned`);
  assert.match(dockerfile, /ENV NODE_ENV=production/);
  assert.doesNotMatch(dockerfile, /apk add/, 'no unpinned apk packages');
});

test('installing twice keeps all data: every file byte for byte, and the profile you edited', () => {
  const s = setup();
  try {
    const first = s.run();
    assert.equal(first.status, 0, first.stderr + first.stdout);
    const profile = JSON.parse(readFileSync(join(s.home, 'config/machine.json'), 'utf8'));
    assert.deepEqual(validate('machine', profile).errors, []);
    assert.equal(profile.paths.storage, join(s.home, 'storage'));
    assert.ok(existsSync(join(s.home, 'core/keys/receipts.pub')));

    // The box gets used: app data, a busier database, a profile the owner changed.
    mkdirSync(join(s.home, 'storage/zim'), { recursive: true });
    writeFileSync(join(s.home, 'storage/zim/wikipedia.zim'), 'a big library');
    writeFileSync(join(s.home, 'core/core.db'), 'owner, chats, receipts');
    writeFileSync(join(s.home, 'core/receipts.jsonl'), '{"type":"INSTALL"}\n');
    profile.ollama.contextLength = 16384;
    writeFileSync(join(s.home, 'config/machine.json'), JSON.stringify(profile, null, 2));
    const before = snapshot(s.home);

    const second = s.run();
    assert.equal(second.status, 0, second.stderr + second.stdout);
    assert.match(second.stdout, /Kept your machine profile/);
    assert.deepEqual(snapshot(s.home), before);
    assert.equal(readFileSync(join(s.home, 'install.log'), 'utf8').trim().split('\n').length, 2);

    const calls = readFileSync(s.log, 'utf8').trim().split('\n');
    for (const c of calls) assert.doesNotMatch(c, /\b(down|rm|prune|rmi)\b/, c);
    // The core starts before the installer, each run, so the installer finds the core's key.
    const ups = calls.filter((c) => / up -d /.test(c)).map((c) => c.split(' ').pop());
    assert.deepEqual(ups, ['core', 'installer', 'core', 'installer']);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('with --import the dump is brought over once; the same dump again changes nothing', () => {
  const s = setup();
  try {
    const dump = join(s.dir, 'nomad.sql');
    writeFileSync(dump, '-- a dump');
    const first = s.run('--import', dump);
    assert.equal(first.status, 0, first.stderr + first.stdout);
    assert.match(first.stdout, /Imported the old box/);
    const second = s.run('--import', dump);
    assert.equal(second.status, 0, second.stderr + second.stdout);
    assert.match(second.stdout, /imported before; nothing changed/);
    const calls = readFileSync(s.log, 'utf8').trim().split('\n');
    const runs = calls.filter((c) => c.includes(' run --rm --no-deps '));
    assert.equal(runs.length, 2);
    assert.match(runs[0], new RegExp(`-v ${dump.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:/import/nomad.sql:ro core node .*scripts/import-install\\.mts /import/nomad\\.sql`));
    // The core is stopped before the import writes its database, and started after.
    const stopAt = calls.findIndex((c) => / stop core$/.test(c));
    const runAt = calls.findIndex((c) => c.includes(' run --rm --no-deps '));
    const upAt = calls.findIndex((c) => / up -d core$/.test(c));
    assert.ok(stopAt < runAt && runAt < upAt, calls.join('\n'));
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('it refuses a system folder, a missing dump and a key path Docker turned into a folder, and writes nothing', () => {
  const s = setup();
  try {
    for (const [args, why] of [
      [['--home', '/etc'], /system folder/],
      [['--home', 'relative'], /absolute path/],
      [['--import', join(s.dir, 'missing.sql')], /does not exist/],
    ] as const) {
      const r = spawnSync('bash', [script, ...(args[0] === '--home' ? [] : ['--home', s.home]), ...args], { encoding: 'utf8', env: { PATH: `${join(s.dir, 'bin')}:${process.env.PATH}`, FAKE_LOG: s.log, HOME: s.dir } });
      assert.equal(r.status, 1);
      assert.match(r.stderr, why);
    }
    assert.equal(existsSync(s.home), false);
    mkdirSync(join(s.home, 'core/keys/receipts.pub'), { recursive: true });
    const r = s.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /is a folder/);
    assert.ok(statSync(join(s.home, 'core/keys/receipts.pub')).isDirectory(), 'left as it was');
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test('--lan turns on the network listener once, keeps it on later runs, and passes this machine\'s private addresses', () => {
  const s = setup();
  try {
    const plain = s.run();
    assert.equal(plain.status, 0, plain.stderr + plain.stdout);
    assert.equal(existsSync(join(s.home, 'config/lan.env')), false, 'off unless asked');
    assert.deepEqual(readFileSync(`${s.log}.lan`, 'utf8').trim().split('\n'), ['unset|unset'], 'off: no addresses, and the HTTPS port stays on this machine');

    const on = s.run('--lan');
    assert.equal(on.status, 0, on.stderr + on.stdout);
    const env = readFileSync(join(s.home, 'config/lan.env'), 'utf8');
    assert.match(env, /^FRAYMUS_LAN=1$/m);
    assert.match(env, /^FRAYMUS_LAN_NAMES=[a-z0-9-]+\.local$/m);
    assert.match(on.stdout, /https:\/\/[a-z0-9-]+\.local:8443/);
    const before = snapshot(s.home);

    // Later runs keep the file as it is (it is yours now) and find the addresses again.
    const again = s.run();
    assert.equal(again.status, 0, again.stderr + again.stdout);
    assert.match(again.stdout, /Kept .*lan\.env/);
    assert.deepEqual(snapshot(s.home), before);
    const passed = readFileSync(`${s.log}.lan`, 'utf8').split('\n').slice(0, -1);
    assert.equal(passed.length, 3);
    assert.equal(passed[0], 'unset|unset');
    for (const line of passed.slice(1)) assert.match(line, /\|0\.0\.0\.0$/, 'on: the HTTPS port is published to the network');
    for (const v of passed.slice(1).map((l) => l.split('|')[0])) for (const ip of v.split(',').filter(Boolean)) assert.match(ip, /^(10|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./, ip);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});
