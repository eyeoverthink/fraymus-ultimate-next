import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONTRACTS, validate, type ContractName } from '../src/index.ts';

const valid = JSON.parse(readFileSync(new URL('../fixtures/valid.json', import.meta.url), 'utf8')) as Record<ContractName, Record<string, unknown>>;
const names = Object.keys(CONTRACTS) as ContractName[];

/** Copy of a valid example with one change applied. */
function with_(name: ContractName, change: (v: any) => void) {
  const v = structuredClone(valid[name]);
  change(v);
  return v;
}

test('every contract has a valid example, and it passes', () => {
  assert.deepEqual(Object.keys(valid).sort(), [...names].sort());
  for (const name of names) {
    const r = validate(name, valid[name]);
    assert.ok(r.ok, `${name}: ${r.errors.join('; ')}`);
  }
});

const refused: [ContractName, string, (v: any) => void][] = [
  ['app', 'an image with no tag or digest', (v) => { v.image = 'ghcr.io/eyeoverthink/agent-factory'; }],
  ['app', 'a host port above 65535', (v) => { v.ports[0].host = 70000; }],
  ['app', 'a relative volume source', (v) => { v.volumes[0].source = 'data'; }],
  ['app', 'an unknown field', (v) => { v.privileged = true; }],
  ['app', 'a ui that is neither port nor path', (v) => { v.ui = { url: 'http://x' }; }],
  ['app', 'a missing dockerExtra', (v) => { delete v.dockerExtra; }],
  ['tool', 'an unknown risk level', (v) => { v.risk = 'medium'; }],
  ['tool', 'an MCP source with no server', (v) => { v.source = { kind: 'mcp', tool: 'status' }; }],
  ['skill', 'a PASS with no signature', (v) => { v.exam = { status: 'PASS' }; }],
  ['skill', 'a short hash', (v) => { v.sha256 = 'abc'; }],
  ['provider', 'an unknown capability', (v) => { v.capabilities = ['telepathy']; }],
  ['provider', 'no network class', (v) => { delete v.network; }],
  ['content', 'a non-http url', (v) => { v.url = 'file:///etc/passwd'; }],
  ['receipt', 'a hash without 0x', (v) => { v.hash = '1'.repeat(64); }],
  ['receipt', 'an unknown record type', (v) => { v.type = 'DELETE_EVERYTHING'; }],
  ['approval', 'approved with no decider', (v) => { delete v.decidedBy; }],
  ['approval', 'a time that is not ISO 8601', (v) => { v.expiresAt = 'tomorrow'; }],
  ['plan', 'an unknown action', (v) => { v.action = 'exec'; }],
  ['plan', 'a stop that carries a manifest', (v) => { v.app = {}; }],
  ['plan', 'an install with no manifest', (v) => { v.action = 'install'; }],
  ['plan', 'a relative storage root', (v) => { v.storageRoot = 'storage'; }],
  ['plan', 'an update with no manifest', (v) => { v.action = 'update'; }],
  ['plan', 'a rollback that carries a manifest', (v) => { v.action = 'rollback'; v.app = {}; }],
  ['machine', 'a Windows drive path', (v) => { v.paths.storage = 'D:\\Fraymus\\storage'; }],
  ['machine', 'a relative data folder', (v) => { v.paths.data = 'data'; }],
  ['machine', 'a context size off the ladder', (v) => { v.ollama.contextLength = 10000; }],
  ['machine', 'an unknown GPU choice', (v) => { v.gpu.use = 'intel'; }],
  ['machine', 'an HSA override that is not a version', (v) => { v.gpu.amdHsaOverride = '11'; }],
  ['machine', 'an unknown field', (v) => { v.mounts = ['/mnt/d/Models']; }],
  ['app', 'a GPU other than nvidia or any', (v) => { v.gpu = 'amd'; }],
  ['app', 'an AMD image with no tag', (v) => { v.gpuImages = { amd: 'ollama/ollama' }; }],
  ['stack', 'no members', (v) => { v.members = []; }],
  ['stack', 'a member that is not a valid app', (v) => { v.members[0].image = 'pgvector/pgvector'; }],
  ['stack', 'a member secret with a lower-case name', (v) => { v.members[0].secrets[0].name = 'pw'; }],
  ['stack', 'a member GPU other than nvidia', (v) => { v.members[0].gpu = 'amd'; }],
  ['stack', 'a member port bound to another address', (v) => { v.members[0].ports[0].bind = '10.0.0.5'; }],
  ['stack', 'a member config at a relative path', (v) => { v.members[0].configs[0].target = 'init.sql'; }],
];

for (const [name, what, change] of refused) {
  test(`${name}: refuses ${what}`, () => {
    const r = validate(name, with_(name, change));
    assert.equal(r.ok, false);
    assert.ok(r.errors.length > 0);
  });
}
