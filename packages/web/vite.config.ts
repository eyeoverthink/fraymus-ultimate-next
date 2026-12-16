import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: here,
  base: '/',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0 },
  // During `npx vite packages/web`, API calls go to a core on 8380 (npm start).
  server: { proxy: { '/api': 'http://127.0.0.1:8380', '/v1': 'http://127.0.0.1:8380' } },
  test: { root: here, environment: 'jsdom', include: ['test/**/*.test.tsx'], setupFiles: ['test/setup.ts'] },
} as never);
