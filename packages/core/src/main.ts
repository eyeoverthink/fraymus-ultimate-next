// Starts the core: node packages/core/src/main.ts
// FRAYMUS_DATA_DIR (default ./data), FRAYMUS_HOST (default 127.0.0.1), FRAYMUS_PORT (default 8380),
// FRAYMUS_ALLOW_REMOTE=1 to listen on another address.
// FRAYMUS_ALLOWED_HOSTS: comma-separated host:port names the core also answers (default: only localhost,
// 127.0.0.1 and [::1] on its port, plus the address it is bound to).
// FRAYMUS_INSTALLER_SOCKET: the installer's socket; without it apps can be browsed but not installed.
// FRAYMUS_STORAGE_ROOT (default /opt/fraymus/storage): the host folder apps keep their data in.
// FRAYMUS_APP_NETWORK (default fraymus_apps), FRAYMUS_RESERVED_PORTS (default 8380).
// FRAYMUS_GATE_PUBLIC_KEY (or FRAYMUS_GATE_PUBLIC_KEY_FILE): the agent-exam-platform gate keys
// (base64, comma-separated) whose PASS lets an app from your own repos install.
// FRAYMUS_OLLAMA_URL, FRAYMUS_QDRANT_URL, FRAYMUS_LIBRARY_URL, FRAYMUS_MAPS_DIR: where the knowledge
// module embeds, stores, finds library pages and reads maps (defaults: the installed apps, knowledge.db
// and maps/ in the data folder).
// FRAYMUS_SEARXNG_URL, FRAYMUS_BROWSE_URL, FRAYMUS_MCP_CONFIG, FRAYMUS_SKILLS_DIR, FRAYMUS_SKILL_REGISTRY: the
// agent runtime's web search, page reader, MCP servers (with allow-lists) and gate-passed skills.
// FRAYMUS_MEMORY_URL, FRAYMUS_MEMORY_API_KEY (or FRAYMUS_MEMORY_API_KEY_FILE), FRAYMUS_MEMORY_BANK, FRAYMUS_FLYGNN_URL:
// Hindsight and flygnn (defaults: fraymus-memory from the spine stack with the key the core made for it,
// bank fraymus; the fraymus_flygnn app).
import { readFileSync } from 'node:fs';
import { createCore } from './server.ts';
import { sendPlan } from '../../installer/src/http.ts';

const socket = process.env.FRAYMUS_INSTALLER_SOCKET;
const gateKeyText = process.env.FRAYMUS_GATE_PUBLIC_KEY ?? (process.env.FRAYMUS_GATE_PUBLIC_KEY_FILE ? readFileSync(process.env.FRAYMUS_GATE_PUBLIC_KEY_FILE, 'utf8') : '');
const gateKeys = gateKeyText.split(/[,\s]+/).filter(Boolean);
const core = await createCore({
  dataDir: process.env.FRAYMUS_DATA_DIR ?? 'data',
  host: process.env.FRAYMUS_HOST ?? '127.0.0.1',
  port: Number(process.env.FRAYMUS_PORT ?? 8380),
  allowRemote: process.env.FRAYMUS_ALLOW_REMOTE === '1',
  allowedHosts: (process.env.FRAYMUS_ALLOWED_HOSTS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  reservedPorts: (process.env.FRAYMUS_RESERVED_PORTS ?? '8380').split(',').map(Number),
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
        storageRoot: process.env.FRAYMUS_STORAGE_ROOT ?? '/opt/fraymus/storage',
        network: process.env.FRAYMUS_APP_NETWORK ?? 'fraymus_apps',
        async send(signed) {
          const { status, outcome } = await sendPlan(socket, signed);
          if (!outcome || typeof outcome.status !== 'string') throw new Error(`The installer answered HTTP ${status} without an outcome.`);
          return outcome;
        },
      }
    : null,
});
const { url } = await core.listen();
const setup = core.state.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
console.log(`Fraymus core listening on ${url}${setup.n === 0 ? ' — no owner yet: POST /api/setup from this machine' : ''}${socket ? '' : ' (no installer: apps are read-only)'}`);
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => void core.close().then(() => process.exit(0)));
