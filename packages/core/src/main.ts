// Starts the core: node packages/core/src/main.ts
// FRAYMUS_MACHINE (default /etc/fraymus/machine.json): the machine profile (fraymus-machine/1) with this machine's
// data folder, storage root, GPU choice, Ollama settings and context sizes; a missing file means the defaults.
// The variables below override it (the box's compose file uses them for paths inside the containers).
// FRAYMUS_DATA_DIR (default: the profile's paths.data, or ./data with no profile), FRAYMUS_HOST (default 127.0.0.1), FRAYMUS_PORT (default 8380),
// FRAYMUS_ALLOW_REMOTE=1 to listen on another address.
// FRAYMUS_ALLOWED_HOSTS: comma-separated host:port names the core also answers (default: only localhost,
// 127.0.0.1 and [::1] on its port, plus the address it is bound to).
// FRAYMUS_INSTALLER_SOCKET: the installer's socket; without it apps can be browsed but not installed.
// FRAYMUS_STORAGE_ROOT (default: the profile's paths.storage, /opt/fraymus/storage): the host folder apps keep their data in.
// FRAYMUS_APP_NETWORK (default fraymus_apps), FRAYMUS_RESERVED_PORTS (default 8380,8443).
// FRAYMUS_GATE_PUBLIC_KEY (or FRAYMUS_GATE_PUBLIC_KEY_FILE): the agent-exam-platform gate keys
// (base64, comma-separated) whose PASS lets an app from your own repos install.
// FRAYMUS_OLLAMA_URL, FRAYMUS_QDRANT_URL, FRAYMUS_LIBRARY_URL, FRAYMUS_MAPS_DIR: where the knowledge
// module embeds, stores, finds library pages and reads maps (defaults: the installed apps, knowledge.db
// and maps/ in the data folder).
// FRAYMUS_SEARXNG_URL, FRAYMUS_BROWSE_URL, FRAYMUS_MCP_CONFIG, FRAYMUS_SKILLS_DIR, FRAYMUS_SKILL_REGISTRY: the
// agent runtime's web search, page reader, MCP servers (with allow-lists) and gate-passed skills.
// FRAYMUS_LAN=1, FRAYMUS_LAN_NAMES, FRAYMUS_LAN_ADDRESSES, FRAYMUS_LAN_PORT (step 16): the HTTPS listener for phones and
// laptops on the local network, over the profile's lan section (names and addresses are added to the profile's).
// FRAYMUS_MEMORY_URL, FRAYMUS_MEMORY_API_KEY (or FRAYMUS_MEMORY_API_KEY_FILE), FRAYMUS_MEMORY_BANK, FRAYMUS_FLYGNN_URL:
// Hindsight and flygnn (defaults: fraymus-memory from the spine stack with the key the core made for it,
// bank fraymus; the fraymus_flygnn app).
import { readFileSync } from 'node:fs';
import { createCore } from './server.ts';
import { installerHealth, sendPlan } from '../../installer/src/http.ts';
import { loadMachine, systemProbe } from '../../machine/src/index.ts';
import { isPrivateIp } from '../../lan/src/index.ts';

const socket = process.env.FRAYMUS_INSTALLER_SOCKET;
const gateKeyText = process.env.FRAYMUS_GATE_PUBLIC_KEY ?? (process.env.FRAYMUS_GATE_PUBLIC_KEY_FILE ? readFileSync(process.env.FRAYMUS_GATE_PUBLIC_KEY_FILE, 'utf8') : '');
const gateKeys = gateKeyText.split(/[,\s]+/).filter(Boolean);
// The core has no Docker socket, so it cannot ask about the NVIDIA runtime; the installer decides that for real.
const machine = loadMachine(process.env.FRAYMUS_MACHINE ?? '/etc/fraymus/machine.json', systemProbe({ docker: false }));
const list = (v: string | undefined) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const lanProfile = machine.profile.lan;
const envAddresses = list(process.env.FRAYMUS_LAN_ADDRESSES).filter((ip) => {
  if (isPrivateIp(ip)) return true;
  console.warn(`Left out ${ip} from FRAYMUS_LAN_ADDRESSES: the box's certificate authority covers private network addresses only.`);
  return false;
});
const lan = {
  enabled: process.env.FRAYMUS_LAN === '1' || lanProfile.enabled,
  port: Number(process.env.FRAYMUS_LAN_PORT || lanProfile.port),
  names: [...new Set([...lanProfile.names, ...list(process.env.FRAYMUS_LAN_NAMES).map((n) => n.toLowerCase())])],
  addresses: [...new Set([...lanProfile.addresses, ...envAddresses])],
};
const core = await createCore({
  machine,
  lan,
  dataDir: process.env.FRAYMUS_DATA_DIR ?? (machine.file ? machine.profile.paths.data : 'data'),
  host: process.env.FRAYMUS_HOST ?? '127.0.0.1',
  port: Number(process.env.FRAYMUS_PORT ?? 8380),
  allowRemote: process.env.FRAYMUS_ALLOW_REMOTE === '1',
  allowedHosts: (process.env.FRAYMUS_ALLOWED_HOSTS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  reservedPorts: (process.env.FRAYMUS_RESERVED_PORTS ?? '8380,8443').split(',').map(Number),
  gateKeys,
  knowledge: {
    ollamaUrl: process.env.FRAYMUS_OLLAMA_URL || undefined,
    qdrantUrl: process.env.FRAYMUS_QDRANT_URL || undefined,
    libraryUrl: process.env.FRAYMUS_LIBRARY_URL || undefined,
    mapsDir: process.env.FRAYMUS_MAPS_DIR || undefined,
  },
  agents: {
    searxngUrl: process.env.FRAYMUS_SEARXNG_URL || undefined,
    browseUrl: process.env.FRAYMUS_BROWSE_URL || undefined,
    mcpConfigFile: process.env.FRAYMUS_MCP_CONFIG || undefined,
    skillsDir: process.env.FRAYMUS_SKILLS_DIR || undefined,
    skillRegistryFile: process.env.FRAYMUS_SKILL_REGISTRY || undefined,
  },
  memory: {
    hindsightUrl: process.env.FRAYMUS_MEMORY_URL || undefined,
    hindsightApiKey:
      process.env.FRAYMUS_MEMORY_API_KEY ||
      (process.env.FRAYMUS_MEMORY_API_KEY_FILE ? readFileSync(process.env.FRAYMUS_MEMORY_API_KEY_FILE, 'utf8').trim() : undefined) ||
      undefined,
    bank: process.env.FRAYMUS_MEMORY_BANK || undefined,
    flygnnUrl: process.env.FRAYMUS_FLYGNN_URL || undefined,
  },
  installer: socket
    ? {
        storageRoot: process.env.FRAYMUS_STORAGE_ROOT ?? machine.profile.paths.storage,
        network: process.env.FRAYMUS_APP_NETWORK ?? 'fraymus_apps',
        async send(signed) {
          const { status, outcome } = await sendPlan(socket, signed);
          if (!outcome || typeof outcome.status !== 'string') throw new Error(`The installer answered HTTP ${status} without an outcome.`);
          return outcome;
        },
        health: () => installerHealth(socket),
      }
    : null,
});
const { url, lanUrls } = await core.listen();
const setup = core.state.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
console.log(`Machine: ${machine.file ?? 'default profile'}; GPU apps would run on ${machine.decision.accel}`);
console.log(`Fraymus core listening on ${url}${setup.n === 0 ? ' — no owner yet: POST /api/setup from this machine' : ''}${socket ? '' : ' (no installer: apps are read-only)'}`);
if (lanUrls.length) {
  console.log(`On the local network: ${lanUrls.join(', ')} (HTTPS; certificate authority ${core.state.lan.certs!.caFingerprint})`);
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => void core.close().then(() => process.exit(0)));
