// A real core for the shell's tests (test/core.test.tsx), in its own Node process: run_shell is a
// stand-in that records it ran, so an approval can be watched end to end. Prints one line: the URL.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCore } from '../../core/src/index.ts';
import { hashEmbedder } from '../../knowledge/test/helpers.ts';

const dir = process.argv[2];
const core = await createCore({
  dataDir: join(dir, 'data'),
  port: 0,
  knowledge: { embed: hashEmbedder },
  agents: {
    tools: {
      run_shell: async () => {
        appendFileSync(join(dir, 'ran.log'), 'run_shell\n');
        return { ok: true, content: 'exit 0', summary: 'exit 0' };
      },
    },
  },
});
const { url } = await core.listen();
console.log(url);
process.on('SIGTERM', () => void core.close().then(() => process.exit(0)));
