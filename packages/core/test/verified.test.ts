// Step 6: apps from your own repos join the catalog only with a signed PASS from the
// agent-exam-platform gate. The passes in fixtures/gate were made by the gate's own code
// (scripts/make-gate-fixture.py) with a throwaway key, so these tests read its real format.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppManifest } from '../../contracts/src/types.ts';
import { createCore, type Core } from '../src/index.ts';
import { gateKeyId, isOwnRepo, manifestHash, verifyGatePass } from '../src/verified.ts';
import { Installer, type ComposeRunner, type RunResult } from '../../installer/src/index.ts';
import { createSigner, verifyLog } from '../../receipts/src/index.ts';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const fixtures = here('./fixtures/gate');
const committed = here('../../../catalog/verified/nomad_agent_factory/manifest.json');
const manifest = JSON.parse(readFileSync(committed, 'utf8')) as AppManifest;
const PASS = readFileSync(join(fixtures, 'agent-factory.pass.json'), 'utf8').replace(/\n$/, '');
const TRANSMUTE = readFileSync(join(fixtures, 'agent-factory.transmute.json'), 'utf8').replace(/\n$/, '');
const KEY = readFileSync(join(fixtures, 'test-gate.pub'), 'utf8').trim();
const PASSWORD = 'correct horse battery staple';
const DIGEST = 'd68319682b45a5bdaea47232a3c057b7f0b093b9dddf9887d4b27ecb62153e6d';

const variant = (change: (m: AppManifest) => void) => {
  const m = structuredClone(manifest);
  change(m);
  return m;
};

test('the committed Agent Factory manifest pins the real 0.1.0 image by digest', () => {
  assert.equal(manifest.image, `ghcr.io/eyeoverthink/agent-factory:0.1.0@sha256:${DIGEST}`);
  assert.equal(isOwnRepo(manifest, ['eyeoverthink']), true);
  assert.equal(isOwnRepo({ ...manifest, image: 'ghcr.io/kiwix/kiwix-serve:3.8.1', sourceRepo: null }, ['eyeoverthink']), false);
});

test("a pass made by the gate's own code for this manifest is accepted with that gate's key", async () => {
  const r = await verifyGatePass(PASS, manifest, [KEY]);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.keyId, gateKeyId(KEY));
  assert.match(PASS, new RegExp(manifestHash(manifest)));
});

test('a changed image digest is refused, and so is any other change to the manifest', async () => {
  const flipped = DIGEST.slice(0, -1) + (DIGEST.endsWith('d') ? 'e' : 'd');
  const cases: [string, AppManifest, RegExp][] = [
    ['changed digest', variant((m) => (m.image = `ghcr.io/eyeoverthink/agent-factory:0.1.0@sha256:${flipped}`)), /different manifest/],
    ['tag with no digest', variant((m) => (m.image = 'ghcr.io/eyeoverthink/agent-factory:0.1.0')), /pin its image by digest/],
    ['latest', variant((m) => (m.image = `ghcr.io/eyeoverthink/agent-factory:latest@sha256:${DIGEST}`)), /different manifest/],
    ['another port', variant((m) => (m.ports[0].host = 8511)), /different manifest/],
    ['a mount added', variant((m) => m.volumes.push({ source: '/srv', target: '/srv', mode: null })), /different manifest/],
  ];
  for (const [what, m, why] of cases) {
    const r = await verifyGatePass(PASS, m, [KEY]);
    assert.equal(r.ok, false, what);
    assert.match(r.reason, why, what);
  }
});

test('refuses a pass that is edited, for the wrong scope, from an untrusted gate, or when no gate key is set', async () => {
  const refused = async (text: string, keys: string[], why: RegExp) => {
    const r = await verifyGatePass(text, manifest, keys);
    assert.equal(r.ok, false, String(why));
    assert.match(r.reason, why);
  };
  await refused(PASS.replace('"pass":true', '"pass":false'), [KEY], /does not match/);
  await refused(PASS.replace('"scope":"publish"', '"scope":"evolve"'), [KEY], /does not match/);
  await refused(PASS.replace('{"payload":{', '{"payload": {'), [KEY], /does not match/);
  await refused(PASS.replace(/"sig":"(.)/, (_, c) => `"sig":"${c === 'A' ? 'B' : 'A'}`), [KEY], /does not match|one allowed way/);
  await refused(PASS + ' ', [KEY], /one allowed way/);
  await refused(TRANSMUTE, [KEY], /scope "transmute"/);
  const stranger = (await createSigner()).publicKey;
  await refused(PASS, [stranger], /does not trust/);
  await refused(PASS, [], /No gate key is set/);
  await refused('{"pass":true}', [KEY], /Not a gate report/);
});

// ── Through the core ──────────────────────────────────────────────────────────────────────────

class FakeDocker implements ComposeRunner {
  async run(args: string[]): Promise<RunResult> {
    const verb = args[args.indexOf('-f') + 2];
    if (verb === 'ps') {
      const c = JSON.parse(readFileSync(args[args.indexOf('-f') + 1], 'utf8'));
      return { code: 0, stdout: JSON.stringify({ Service: Object.keys(c.services)[0], State: 'running', Health: '' }), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  }
}

async function box(opts: { withPass: boolean; gateKeys: string[]; dataDir?: string }) {
  const dataDir = opts.dataDir ?? mkdtempSync(join(tmpdir(), 'fraymus-verified-'));
  const verifiedDir = mkdtempSync(join(tmpdir(), 'fraymus-verified-catalog-'));
  mkdirSync(join(verifiedDir, 'nomad_agent_factory'));
  cpSync(committed, join(verifiedDir, 'nomad_agent_factory', 'manifest.json'));
  if (opts.withPass) writeFileSync(join(verifiedDir, 'nomad_agent_factory', 'gate-pass.json'), PASS + '\n');
  const stateDir = mkdtempSync(join(tmpdir(), 'fraymus-installer-'));
  let installer!: Installer;
  const core: Core = await createCore({
    dataDir, port: 0, verifiedDir, gateKeys: opts.gateKeys,
    installer: { storageRoot: '/opt/fraymus/storage', network: 'fraymus_apps', send: (s) => installer.execute(s) },
  });
  installer = new Installer({ trustedPublicKey: core.state.chain.signer.publicKey, stateDir, runner: new FakeDocker(), sleep: async () => {} });
  const base = (await core.listen()).url;
  let auth = { cookie: '', csrf: '' };
  const setup = await fetch(base + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: PASSWORD }) });
  if (setup.status === 201) auth = { cookie: (setup.headers.get('set-cookie') ?? '').split(';')[0], csrf: (await setup.json()).csrf };
  else {
    const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: PASSWORD }) });
    auth = { cookie: (login.headers.get('set-cookie') ?? '').split(';')[0], csrf: (await login.json()).csrf };
  }
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: { cookie: auth.cookie, 'x-csrf-token': auth.csrf, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const install = async (id: string) => {
    const r = await call('POST', `/api/apps/${id}/install`, {});
    return r.status === 202 ? { status: 202, job: await core.state.apps.wait(r.body.id) } : { status: r.status, error: r.body.error as string };
  };
  const cleanup = async (keepData = false) => {
    await core.close();
    rmSync(verifiedDir, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
    if (!keepData) rmSync(dataDir, { recursive: true, force: true });
  };
  return { core, call, install, installer, dataDir, cleanup };
}

test('Agent Factory with a PASS from a trusted gate installs as the exact pinned image', async () => {
  const b = await box({ withPass: true, gateKeys: [KEY] });
  try {
    const v = (await b.call('GET', '/api/verified')).body as { appId: string; verified: boolean; reason: string; keyId: string }[];
    const af = v.find((x) => x.appId === 'nomad_agent_factory')!;
    assert.deepEqual([af.verified, af.keyId], [true, gateKeyId(KEY)]);
    const translate = v.find((x) => x.appId === 'nomad_translate')!;
    assert.equal(translate.verified, false, 'Translate is from your repos too and has no pass');
    const { job } = await b.install('nomad_agent_factory');
    assert.equal(job!.state, 'done', JSON.stringify(job!.steps));
    const compose = JSON.parse(readFileSync(b.installer.composeFile('nomad_agent_factory'), 'utf8'));
    assert.equal(compose.services.nomad_agent_factory.image, `ghcr.io/eyeoverthink/agent-factory:0.1.0@sha256:${DIGEST}`);
    const tag = await b.call('POST', '/api/apps/nomad_agent_factory/update', { tag: '0.2.0' });
    assert.equal(tag.status, 409);
    assert.match(tag.body.error, /new gate pass, not to a tag/);
    const t = await b.install('nomad_translate');
    assert.equal(t.status, 409);
    assert.match(t.error!, /needs a signed PASS/);
  } finally {
    await b.cleanup();
  }
});

test('without a trusted gate key, the same pass does not let Agent Factory install', async () => {
  for (const keys of [[], [(await createSigner()).publicKey]]) {
    const b = await box({ withPass: true, gateKeys: keys });
    try {
      const r = await b.install('nomad_agent_factory');
      assert.equal(r.status, 409);
      assert.match(r.error!, /needs a signed PASS.*(No gate key|does not trust)/);
    } finally {
      await b.cleanup();
    }
  }
});

test('adding a verified app through the API: a changed digest is refused with a receipt; the real pass is admitted and kept across a restart', async () => {
  const b = await box({ withPass: false, gateKeys: [KEY] });
  try {
    assert.equal((await b.install('nomad_agent_factory')).status, 409, 'no pass yet');
    const bad = await b.call('POST', '/api/verified', { manifest: variant((m) => (m.image = m.image.replace(DIGEST, 'f'.repeat(64)))), gatePass: PASS });
    assert.equal(bad.status, 422);
    assert.match(bad.body.error, /different manifest/);
    const notOurs = await b.call('POST', '/api/verified', { manifest: variant((m) => { m.image = `ghcr.io/kiwix/kiwix-serve:3.8.1@sha256:${DIGEST}`; m.sourceRepo = null; }), gatePass: PASS });
    assert.equal(notOurs.status, 422);
    const good = await b.call('POST', '/api/verified', { manifest, gatePass: PASS + '\n' });
    assert.equal(good.status, 201, JSON.stringify(good.body));
    assert.equal(good.body.verified, true);
    const log = readFileSync(b.core.state.chain.log.file, 'utf8');
    const v = await verifyLog(log, b.core.state.chain.signer.publicKey);
    assert.ok(v.ok);
    assert.ok(v.records.some((r) => r.type === 'HELD' && /refused: The gate pass was signed for a different manifest/.test(r.what)));
    assert.ok(v.records.some((r) => r.type === 'APPROVAL' && /nomad_agent_factory/.test(r.what)));
  } finally {
    await b.cleanup(true);
  }
  // Same data folder, a new start: the added app is checked again and is still verified.
  const again = await box({ withPass: false, gateKeys: [KEY], dataDir: b.dataDir });
  try {
    const { job } = await again.install('nomad_agent_factory');
    assert.equal(job!.state, 'done');
  } finally {
    await again.cleanup();
  }
});
