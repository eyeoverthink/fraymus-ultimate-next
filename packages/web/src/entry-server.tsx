// Pre-renders each page, signed out, at build time (scripts/build-web.mts), so a page shows what it
// is before its script runs.
import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { App } from './App.tsx';

export function render(path: string): string {
  return renderToString(
    <StrictMode>
      <App initialPath={path} />
    </StrictMode>,
  );
}
