// Step 16: the web app installs on a phone or desktop. The service worker keeps the shell for
// offline start (see sw-build.ts); browsers that offer an install prompt get an Install button.
// Service workers need a secure page: https (the box's network listener) or this machine itself.
import { useEffect, useState } from 'react';

type InstallPrompt = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };

export function registerServiceWorker(nav: Navigator = navigator, win: Window = window): boolean {
  if (!('serviceWorker' in nav) || !win.isSecureContext) return false;
  // Not while developing with Vite: its modules are not the built shell.
  if (import.meta.env?.DEV) return false;
  nav.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
  return true;
}

export function InstallButton() {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      e.preventDefault();
      setPrompt(e as InstallPrompt);
    };
    const done = () => setPrompt(null);
    addEventListener('beforeinstallprompt', on);
    addEventListener('appinstalled', done);
    return () => {
      removeEventListener('beforeinstallprompt', on);
      removeEventListener('appinstalled', done);
    };
  }, []);
  if (!prompt) return null;
  return (
    <button
      className="link"
      onClick={async () => {
        await prompt.prompt();
        await prompt.userChoice.catch(() => null);
        setPrompt(null);
      }}
    >
      Install app
    </button>
  );
}
