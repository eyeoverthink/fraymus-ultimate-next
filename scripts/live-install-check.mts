// Live check for step 4, run inside the core container on a machine with Docker:
//   docker exec fraymus_core node --disable-warning=ExperimentalWarning scripts/live-install-check.mts nomad_kiwix_server /opt/fraymus/storage
// Signs an install plan with the core's own key, sends it to the installer over the shared
// socket, and prints what the installer did. Then a stop and a start, and a forged plan that
// must be refused.
import { readFileSync } from 'node:fs';
import { loadSigner, createSigner } from '../packages/receipts/src/index.ts';
import { signPlan, sendPlan } from '../packages/installer/src/index.ts';
import type { AppManifest } from '../packages/contracts/src/types.ts';

const [appId = 'nomad_kiwix_server', storageRoot = '/opt/fraymus/storage'] = process.argv.slice(2);
const socket = process.env.FRAYMUS_INSTALLER_SOCKET ?? '/run/fraymus/installer.sock';
const signer = await loadSigner(JSON.parse(readFileSync('/data/keys/receipts.key.json', 'utf8')));
const app = JSON.parse(readFileSync(`catalog/apps/${appId}.json`, 'utf8')) as AppManifest;
const base = { app, storageRoot, network: 'fraymus_apps' };

for (const action of ['install', 'stop', 'start'] as const) {
  const { status, outcome } = await sendPlan(socket, await signPlan({ ...base, action }, signer));
  console.log(`${action}: HTTP ${status}, ${outcome.status}${outcome.reasons.length ? ` (${outcome.reasons.join('; ')})` : ''}`);
  if (outcome.output) console.log(outcome.output.trim().split('\n').slice(-5).join('\n'));
  if (!outcome.ok) process.exit(1);
}
const forged = await sendPlan(socket, await signPlan({ ...base, action: 'stop' }, await createSigner()));
console.log(`forged plan: HTTP ${forged.status}, ${forged.outcome.status} (${forged.outcome.reasons.join('; ')})`);
process.exit(forged.status === 403 ? 0 : 1);
