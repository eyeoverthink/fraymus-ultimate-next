// Brings an existing Fraymus Ultimate box over into this one, from a dump of its database:
//   docker exec nomad_mysql sh -c 'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" nomad' > nomad.sql
//   node scripts/import-install.mts nomad.sql [--storage /opt/project-nomad/storage]
// Run it while the core is stopped (deploy/install.sh --import nomad.sql does that for you). It
// opens the core's data folder (FRAYMUS_DATA_DIR, or the machine profile's paths.data), imports the
// apps list, settings, chat history and links, and prints what came over. Nothing is installed; the
// owner installs the old box's apps from the new one (POST /api/import/apps/install).
// Exit codes: 0 imported, 3 this dump was already imported, 1 anything else.
import { readFileSync } from 'node:fs';
import { createCore } from '../packages/core/src/index.ts';
import { HttpError } from '../packages/core/src/http.ts';
import { loadMachine, systemProbe } from '../packages/machine/src/index.ts';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const at = args.indexOf('--storage');
const storage = at >= 0 ? args[at + 1] : undefined;
if (!file) {
  console.error('usage: node scripts/import-install.mts <nomad.sql> [--storage /opt/project-nomad/storage]');
  process.exit(1);
}
const machine = loadMachine(process.env.FRAYMUS_MACHINE ?? '/etc/fraymus/machine.json', systemProbe({ docker: false }));
const dataDir = process.env.FRAYMUS_DATA_DIR ?? (machine.file ? machine.profile.paths.data : 'data');
const core = await createCore({ dataDir, machine });
try {
  const report = await core.state.imports.importNomad(readFileSync(file, 'utf8'), 'install script', { storage });
  console.log(`Imported the old box (dump sha256 ${report.digest.slice(0, 16)}): ${report.settings} settings, ${report.chats} chats with ${report.messages} messages, ${report.links} links.`);
  for (const a of report.apps) console.log(`  ${a.kind.padEnd(7)} ${a.id}${a.note ? ` — ${a.note}` : ''}`);
  if (Object.keys(report.profile).length) {
    console.log('The old box\'s settings ask for these lines in machine.json (it is yours to change):');
    console.log(JSON.stringify(report.profile, null, 2));
  }
  console.log('Install its apps from the new box: Apps, or POST /api/import/apps/install.');
} catch (e) {
  if (e instanceof HttpError && e.status === 409) {
    console.log('This dump was already imported; nothing changed.');
    process.exitCode = 3;
  } else {
    console.error(e instanceof HttpError ? e.message : e);
    process.exitCode = 1;
  }
} finally {
  await core.close();
}
