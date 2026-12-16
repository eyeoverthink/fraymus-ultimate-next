// Prints the artifact_hash the agent-exam-platform gate signs for a verified app:
// sha256 of the manifest's canonical JSON. Usage:
//   node --disable-warning=ExperimentalWarning scripts/verified-app-hash.mts catalog/verified/<id>/manifest.json
import { readFileSync } from 'node:fs';
import { manifestHash } from '../packages/core/src/verified.ts';
import { assertValid } from '../packages/contracts/src/validate.ts';
import type { AppManifest } from '../packages/contracts/src/types.ts';

const file = process.argv[2];
if (!file) throw new Error('usage: verified-app-hash.mts <manifest.json>');
const m = JSON.parse(readFileSync(file, 'utf8')) as AppManifest;
assertValid('app', m, file);
if (!/@sha256:[a-f0-9]{64}$/.test(m.image)) throw new Error('Pin the image by digest first (image@sha256:…).');
console.log(manifestHash(m));
