import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.ts';
import { Page, Problem } from '../ui.tsx';

type App = { id: string; name: string; description?: string | null; category?: string | null; sourceRepo?: string | null; ui?: { port: number } | null };
type Installed = { appId: string; status: string; image: string; updateAvailable: boolean };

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

  async function act(app: App, action: 'install' | 'start' | 'stop' | 'update') {
    setError(null);
    try {
      const job = await api<{ id: string }>('POST', `/api/apps/${app.id}/${action}`, {});
      setNote(`${app.name}: ${action} started (job ${job.id.slice(0, 8)}).`);
      await refresh();
    } catch (e) {
      setError(e);
    }
  }

  return (
    <Page title="Apps" lead="Programs this box can install. Each runs in its own container; installs go through the installer, which alone holds Docker.">
      <div className="bar">
        <input type="search" aria-label="Search apps" placeholder="Search apps" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {note && <p className="note">{note}</p>}
      <Problem error={error} />
      <ul className="list" aria-label="App catalog">
        {shown.map((a) => {
          const i = byId.get(a.id);
          return (
            <li key={a.id} className="row" data-testid={`app-${a.id}`}>
              <div className="row-main">
                <strong>{a.name}</strong>
                {a.description && <span className="muted">{a.description}</span>}
                {a.sourceRepo?.includes('github.com/eyeoverthink/') && <span className="badge">needs your gate PASS</span>}
              </div>
              <span className={`status ${i ? i.status : 'none'}`}>{i ? i.status : 'not installed'}</span>
              <div className="row-actions">
                {!i && <button onClick={() => act(a, 'install')}>Install</button>}
                {i && i.status !== 'running' && <button onClick={() => act(a, 'start')}>Start</button>}
                {i && i.status === 'running' && <button onClick={() => act(a, 'stop')}>Stop</button>}
                {i?.updateAvailable && <button onClick={() => act(a, 'update')}>Update</button>}
              </div>
            </li>
          );
        })}
      </ul>
      {!shown.length && <p className="muted">No apps match.</p>}
    </Page>
  );
}
