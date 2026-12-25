import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { registerServiceWorker } from './install.tsx';
import { light } from './look/fraymus.js';
import './look/fraymus.css';
import './styles.css';
// Scott OS's three fonts (OFL 1.1), inlined: nothing is fetched from a font host.
import '../../core/vendor/scott-os/scott-os-fonts.css';

light(); // day or night by the clock on this device
const root = document.getElementById('root')!;
const app = (
  <StrictMode>
    <App />
  </StrictMode>
);
// Pages are pre-rendered (signed out) at build time, so they read before the script runs.
if (root.firstElementChild) hydrateRoot(root, app);
else createRoot(root).render(app);
registerServiceWorker();
