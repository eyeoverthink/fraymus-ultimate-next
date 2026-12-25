import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../api.ts';
import { Page, Problem } from '../ui.tsx';
import { shopStyle, sign, receipt, play } from '../look/fraymus.js';
import { photoOf, tradeOf } from '../shops.ts';

type App = { id: string; name: string; description?: string | null; category?: string | null; sourceRepo?: string | null; ui?: { port: number } | null };
type Installed = { appId: string; status: string; image: string; updateAvailable: boolean };

const SLIP = { install: 'Installing', start: 'Opening', stop: 'Closing', update: 'Updating' };

export function Apps() {
  const [apps, setApps] = useState<App[]>([]);
  const [installed, setInstalled] = useState<Installed[]>([]);
  const [q, setQ] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);

  async function refresh() {
    try {
      const [a, i] = await Promise.all([api<App[]>('GET', '/api/apps'), api<Installed[]>('GET', '/api/installed')]);
      setApps(a);
      setInstalled(i);
    } catch (e) {
      setError(e);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);

  const byId = useMemo(() => new Map(installed.map((i) => [i.appId, i])), [installed]);
  const shown = apps.filter((a) => !q || `${a.name} ${a.description ?? ''}`.toLowerCase().includes(q.toLowerCase()));

  const mine = shown.filter((a) => byId.has(a.id));
  const rest = shown.filter((a) => !byId.has(a.id));

  async function act(app: App, action: 'install' | 'start' | 'stop' | 'update') {
    setError(null);
    try {
      const job = await api<{ id: string }>('POST', `/api/apps/${app.id}/${action}`, {});
      setNote(`${app.name}: ${action} started (job ${job.id.slice(0, 8)}).`);
      const slip = receipt({ title: SLIP[action], lines: [app.name, ['Job', job.id.slice(0, 8)]] });
      document.getElementById('roll')?.append(slip);
      setTimeout(() => slip.remove(), 6500);
      void play('receipt').catch(() => undefined);
      await refresh();
    } catch (e) {
      setError(e);
    }
  }

  return (
    <Page title="Apps" lead="Programs this box can install. Each runs in its own container; installs go through the installer, which alone holds Docker.">
      <div className="bar">
        <input type="search" className="f-field" aria-label="Search apps" placeholder="Search apps" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {note && <p className="f-note" role="status">{note}</p>}
      <Problem error={error} />
      {mine.length > 0 && <h2>On your street</h2>}
      <ul className="street" aria-label="Installed apps">
        {mine.map((a) => {
          const i = byId.get(a.id)!;
          const on = i.status === 'running';
          const photo = photoOf(a.id);
          return (
            <li key={a.id} data-testid={`app-${a.id}`} className={on ? 'lot' : 'lot shut'}>
              {photo ? <img src={photo} alt={`The ${a.name} shop front, ${on ? 'lit' : 'dark'}`} /> : <Front a={a} on={on} />}
              <div>
                <strong>{a.name}</strong>
                <span className={on ? 'f-door' : 'f-door closed'}>{on ? 'OPEN' : 'CLOSED'}</span>
                <span className="muted">{a.description}</span>
                <span className="row-actions">
                  <span className="status">{i.status}</span>
                  {!on && <button className="f-btn" onClick={() => act(a, 'start')}>Start</button>}
                  {on && <button className="f-btn plain" onClick={() => act(a, 'stop')}>Stop</button>}
                  {i.updateAvailable && <button className="f-btn" onClick={() => act(a, 'update')}>Update</button>}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      {rest.length > 0 && <h2>Ready to move in</h2>}
      <ul className="fronts" aria-label="App catalog">
        {rest.map((a) => (
          <li key={a.id} data-testid={`app-${a.id}`}>
            <Front a={a} on>
              <span className="status">not installed</span>
              <button className="f-btn" onClick={() => act(a, 'install')}>Install</button>
            </Front>
          </li>
        ))}
      </ul>
      {!shown.length && <p className="muted">No apps match.</p>}
    </Page>
  );
}

// A drawn front, for every app that has no photograph
function Front({ a, on, children }: { a: App; on: boolean; children?: ReactNode }) {
  const trade = tradeOf(a.id);
  return (
    <div className={on ? 'f-shop' : 'f-shop shut'} style={shopStyle(trade)}>
      <strong className="f-name">{a.name}</strong>
      <img className="f-hang" src={sign(trade) || undefined} alt="" />
      <div className="f-awning" />
      <div className="f-window">
        {a.description}
        {a.sourceRepo?.includes('github.com/eyeoverthink/') && <b className="pass">needs your gate PASS</b>}
      </div>
      {children && <div className="f-foot">{children}</div>}
    </div>
  );
}
