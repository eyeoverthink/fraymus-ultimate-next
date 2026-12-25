// The box's web shell (step 11): the look of Fraymus City (look/)
// with the Scott OS workspace inside it. Pages: Home, Apps, Library, Maps, Chat, Approvals and the
// Workspace, and Devices (step 16). Signed out, every page still shows what it is and asks you to sign in.
import { useEffect, useState } from 'react';
import { api, ApiError, setCsrf, type Me } from './api.ts';
import { PAGES, usePath, type PagePath } from './router.ts';
import { SignIn } from './pages/SignIn.tsx';
import { Home } from './pages/Home.tsx';
import { Apps } from './pages/Apps.tsx';
import { Library } from './pages/Library.tsx';
import { Maps } from './pages/Maps.tsx';
import { Chat } from './pages/Chat.tsx';
import { Approvals } from './pages/Approvals.tsx';
import { Workspace } from './pages/Workspace.tsx';
import { Devices } from './pages/Devices.tsx';
import { InstallButton } from './install.tsx';
import { Page } from './ui.tsx';

const LEADS: Record<PagePath, string> = {
  '/': "What's on this box right now.",
  '/apps': 'Programs this box can install, each in its own container.',
  '/library': 'Your documents and the offline library.',
  '/maps': 'Place questions answered from the offline maps.',
  '/chat': "Talk to a model through the box's gateway.",
  '/approvals': 'Agent actions that wait for you, with their signed receipts.',
  '/workspace': 'Scott OS: intent, review cards and a signed proof timeline.',
  '/devices': 'Use the box from your phone or laptop on this network, and sign devices out.',
};

type Who = { state: 'unknown' } | { state: 'offline'; message: string } | { state: 'out'; needsSetup: boolean } | { state: 'in'; me: Me };

export function App({ initialPath }: { initialPath?: string }) {
  const [path, go] = usePath(initialPath);
  // Signed-out until the core says otherwise, so the first paint matches the page the server sent.
  const [who, setWho] = useState<Who>({ state: 'out', needsSetup: false });

  const [attempt, setAttempt] = useState(0);
  // Step 16: the same pages open on a phone over the network; say where the box is from there.
  const [where, setWhere] = useState('this machine');
  useEffect(() => {
    if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) setWhere('your box');
  }, []);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const me = await api<Me>('GET', '/api/me');
        setCsrf(me.csrf);
        if (live) setWho({ state: 'in', me });
      } catch (e) {
        if (e instanceof ApiError && e.status === 0) {
          if (live) setWho({ state: 'offline', message: e.message });
          return;
        }
        const setup = await api<{ needsSetup: boolean }>('GET', '/api/setup').catch(() => ({ needsSetup: false }));
        if (live) setWho({ state: 'out', needsSetup: setup.needsSetup === true });
      }
    })();
    return () => {
      live = false;
    };
  }, [attempt]);

  // On a phone the tabs scroll: keep the one you are on in sight.
  useEffect(() => {
    document.querySelector('.f-tabs [aria-current]')?.scrollIntoView?.({ inline: 'center', block: 'nearest' });
  }, [path]);

  async function signOut() {
    await api('POST', '/api/logout', {}).catch(() => null);
    setCsrf(null);
    setWho({ state: 'out', needsSetup: false });
  }

  const label = PAGES.find((p) => p.path === path)!.label;
  let body;
  if (who.state === 'offline') {
    body = (
      <Page title={label} lead={LEADS[path]}>
        <p className="err" role="alert">{who.message}</p>
        <button className="f-btn" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
      </Page>
    );
  } else if (who.state !== 'in') {
    body = (
      <Page title={label} lead={LEADS[path]}>
        <SignIn needsSetup={who.state === 'out' && who.needsSetup} onSignedIn={(me) => setWho({ state: 'in', me })} />
      </Page>
    );
  } else if (who.me.role !== 'owner' && path !== '/' && path !== '/apps') {
    body = (
      <Page title={label} lead={LEADS[path]}>
        <p className="muted">Your account can look at Home and Apps. The rest is for the box's owner.</p>
      </Page>
    );
  } else {
    body =
      path === '/' ? <Home go={go} /> :
      path === '/apps' ? <Apps /> :
      path === '/library' ? <Library /> :
      path === '/maps' ? <Maps /> :
      path === '/chat' ? <Chat /> :
      path === '/approvals' ? <Approvals /> :
      path === '/devices' ? <Devices onSignedOutHere={() => (setCsrf(null), setWho({ state: 'out', needsSetup: false }))} /> :
      <Workspace />;
  }

  return (
    <div className="f box">
      <header className="top">
        <a className="brand" href="/" onClick={(e) => (e.preventDefault(), go('/'))}>
          Fraymus <span>{where}</span>
        </a>
        <nav aria-label="Pages">
          <ul className="f-tabs">
            {PAGES.map((p) => (
              <li key={p.path}>
                <a href={p.path} aria-current={p.path === path ? 'page' : undefined} onClick={(e) => (e.preventDefault(), go(p.path))}>
                  {p.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="actions">
          <InstallButton />
          {who.state === 'in' ? (
            <>
              <span>{who.me.name}</span>
              <button className="link" onClick={signOut}>Sign out</button>
            </>
          ) : null}
        </div>
      </header>
      <main className={path === '/' && who.state === 'in' ? 'home' : ''}>{body}</main>
      <div className="f-roll" id="roll" aria-live="polite" />
    </div>
  );
}
