// Builds the web shell (step 11) into packages/web/dist: the page bundle, then each page rendered
// once (signed out) into its own index.html, so it reads before its script runs.
//   npm run build:web
import { build } from 'vite';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const web = fileURLToPath(new URL('../packages/web/', import.meta.url));
const config = join(web, 'vite.config.ts');
const dist = join(web, 'dist');
const ssr = join(web, '.ssr');

await build({ configFile: config, logLevel: 'warn' });
await build({ configFile: config, logLevel: 'warn', build: { ssr: join(web, 'src/entry-server.tsx'), outDir: ssr, emptyOutDir: true, copyPublicDir: false } });

const { render } = (await import(pathToFileURL(join(ssr, 'entry-server.js')).href)) as { render: (p: string) => string };
const { PAGES } = (await import(pathToFileURL(join(web, 'src/router.ts')).href)) as { PAGES: Array<{ path: string; label: string }> };
const shell = readFileSync(join(dist, 'index.html'), 'utf8');
for (const p of PAGES) {
  const html = shell
    .replace('<!--app-->', render(p.path))
    .replace('<title>Fraymus</title>', `<title>${p.label} · Fraymus</title>`);
  const out = p.path === '/' ? dist : join(dist, p.path.slice(1));
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'index.html'), html);
}
rmSync(ssr, { recursive: true, force: true });
console.log(`web shell built: ${PAGES.length} pages in ${dist}`);
