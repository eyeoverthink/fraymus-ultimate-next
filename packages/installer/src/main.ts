// Starts the installer: node packages/installer/src/main.ts
// FRAYMUS_TRUSTED_KEY_FILE: the core's public key file (keys/receipts.pub in the core's data folder)
// FRAYMUS_INSTALLER_SOCKET (default /run/fraymus/installer.sock), FRAYMUS_INSTALLER_STATE (default /var/lib/fraymus-installer)
// FRAYMUS_RESERVED_PORTS (default 8380), FRAYMUS_INSTALLER_SOCKET_OWNER uid:gid (default 1000:1000, the core's user)
// FRAYMUS_MACHINE (default /etc/fraymus/machine.json): the machine profile; missing means the defaults. The GPU is
// detected at start (sysfs, nvidia-smi, Docker's runtimes) and decides what GPU apps get.
import { readFileSync } from 'node:fs';
import { Installer } from './service.ts';
import { DockerCli } from './runner.ts';
import { createInstallerServer, listenOnSocket } from './http.ts';
import { composeMachine, loadMachine } from '../../machine/src/profile.ts';

const keyFile = process.env.FRAYMUS_TRUSTED_KEY_FILE;
if (!keyFile) throw new Error('Set FRAYMUS_TRUSTED_KEY_FILE to the core public key file.');
const raw = readFileSync(keyFile, 'utf8').trim();
if (raw.startsWith('{')) throw new Error('FRAYMUS_TRUSTED_KEY_FILE must hold only the public key (receipts.pub), never the key file with the private key.');
const trustedPublicKey = raw;
const socket = process.env.FRAYMUS_INSTALLER_SOCKET ?? '/run/fraymus/installer.sock';
const machine = loadMachine(process.env.FRAYMUS_MACHINE ?? '/etc/fraymus/machine.json');
const installer = new Installer({
  trustedPublicKey,
  stateDir: process.env.FRAYMUS_INSTALLER_STATE ?? '/var/lib/fraymus-installer',
  runner: new DockerCli(),
  reservedPorts: (process.env.FRAYMUS_RESERVED_PORTS ?? '8380').split(',').map(Number),
  machine: composeMachine(machine),
});
const [uid, gid] = (process.env.FRAYMUS_INSTALLER_SOCKET_OWNER ?? '1000:1000').split(':').map(Number);
await listenOnSocket(createInstallerServer(installer, { ok: true, machine: { accel: machine.decision.accel, notes: machine.decision.notes } }), socket, { uid, gid });
console.log(`Fraymus installer listening on ${socket}; GPU apps run on ${machine.decision.accel}${machine.file ? ` (profile ${machine.file})` : ' (default profile)'}`);
for (const note of machine.decision.notes) console.log(`  ${note}`);
