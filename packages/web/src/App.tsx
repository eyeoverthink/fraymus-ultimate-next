// The box's web shell (step 11): the AI creation studio's shell (top bar, panels, its dark look)
// with the Scott OS workspace inside it. Pages: Home, Apps, Library, Maps, Chat, Approvals and the
// Workspace. Signed out, every page still shows what it is and asks you to sign in.
import { useEffect, useState } from 'react';
import { api, setCsrf, type Me } from './api.ts';
import { PAGES, usePath, type PagePath } from './router.ts';
import { SignIn } from './pages/SignIn.tsx';
import { Home } from './pages/Home.tsx';
import { Apps } from './pages/Apps.tsx';
import { Library } from './pages/Library.tsx';
import { Maps } from './pages/Maps.tsx';
import { Chat } from './pages/Chat.tsx';
import { Approvals } from './pages/Approvals.tsx';
import { Workspace } from './pages/Workspace.tsx';
import { Page } from './ui.tsx';

const LEADS: Record<PagePath, string> = {
  '/': "What's on this box right now.",
  '/apps': 'Programs this box can install, each in its own container.',
  '/library': 'Your documents and the offline library.',
  '/maps': 'Place questions answered from the offline maps.',
  '/chat': "Talk to a model through the box's gateway.",
  '/approvals': 'Agent actions that wait for you, with their signed receipts.',
  '/workspace': 'Scott OS: intent, review cards and a signed proof timeline.',
};

type Who = { state: 'unknown' } | { state: 'out'; needsSetup: boolean } | { state: 'in'; me: Me };

export function App({ initialPath }: { initialPath?: string }) {
  const [path, go] = usePath(initialPath);
  // Signed-out until the core says otherwise, so the first paint matches the page the server sent.
  const [who, setWho] = useState<Who>({ state: 'out', needsSetup: false });

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const me = await api<Me>('GET', '/api/me');
        setCsrf(me.csrf);
        if (live) setWho({ state: 'in', me });
      } catch {
        const setup = await api<{ needsSetup: boolean }>('GET', '/api/setup').catch(() => ({ needsSetup: false }));
        if (live) setWho({ state: 'out', needsSetup: setup.needsSetup === true });
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  async function signOut() {
    await api('POST', '/api/logout', {}).catch(() => null);
    setCsrf(null);
    setWho({ state: 'out', needsSetup: false });
  }

  const label = PAGES.find((p) => p.path === path)!.label;
  let body;
  if (who.state !== 'in') {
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
      <Workspace />;
  }

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href="/" onClick={(e) => (e.preventDefault(), go('/'))}>
          <span className="logo" aria-hidden="true">◆</span> Fraymus <span className="badge">this machine</span>
        </a>
        <nav aria-label="Pages">
          <ul className="nav">
            {PAGES.map((p) => (
              <li key={p.path}>
                <a href={p.path} aria-current={p.path === path ? 'page' : undefined} className={p.path === path ? 'on' : ''} onClick={(e) => (e.preventDefault(), go(p.path))}>
                  {p.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="actions">
          {who.state === 'in' ? (
            <>
              <span className="muted">{who.me.name}</span>
              <button onClick={signOut}>Sign out</button>
            </>
          ) : null}
        </div>
      </header>
      <main className="main">{body}</main>
    </div>
  );
}
