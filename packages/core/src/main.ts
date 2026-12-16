// Starts the core: node packages/core/src/main.ts
// FRAYMUS_DATA_DIR (default ./data), FRAYMUS_HOST (default 127.0.0.1), FRAYMUS_PORT (default 8380),
// FRAYMUS_ALLOW_REMOTE=1 to listen on another address.
import { createCore } from './server.ts';

const core = await createCore({
  dataDir: process.env.FRAYMUS_DATA_DIR ?? 'data',
  host: process.env.FRAYMUS_HOST ?? '127.0.0.1',
  port: Number(process.env.FRAYMUS_PORT ?? 8380),
  allowRemote: process.env.FRAYMUS_ALLOW_REMOTE === '1',
});
const { url } = await core.listen();
const setup = core.state.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
console.log(`Fraymus core listening on ${url}${setup.n === 0 ? ' — no owner yet: POST /api/setup from this machine' : ''}`);
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => void core.close().then(() => process.exit(0)));
