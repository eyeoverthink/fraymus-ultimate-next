import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { PagePath } from '../router.ts';
import { short } from '../ui.tsx';

type Summary = {
  installed: number;
  catalog: number;
  waiting: number;
  memory: { hindsight: { configured: boolean; healthy?: boolean; bank?: string }; flygnn: { configured: boolean; healthy?: boolean } } | null;
  models: string[];
  receipts: { verified: boolean; count: number; head: string } | null;
};

async function load(): Promise<Summary> {
  const [installed, catalog, projects, memory, models, receipts] = await Promise.all([
    api<unknown[]>('GET', '/api/installed').catch(() => []),
    api<unknown[]>('GET', '/api/apps').catch(() => []),
    api<{ projects: Array<{ id: string }> }>('GET', '/api/agent/projects').then((r) => r.projects).catch(() => []),
    api<Summary['memory']>('GET', '/api/memory').catch(() => null),
    api<{ data: Array<{ id: string }> }>('GET', '/v1/models').catch(() => ({ data: [] })),
    api<{ verified: boolean; count: number; receipts: Array<{ hash: string }> }>('GET', '/api/receipts?limit=1000').catch(() => null),
  ]);
  let waiting = 0;
  for (const p of projects) {
    const jobs = await api<{ jobs: Array<{ status: string }> }>('GET', `/api/agent/projects/${p.id}/jobs`).then((r) => r.jobs).catch(() => []);
    waiting += jobs.filter((j) => j.status === 'approval').length;
  }
  return {
    installed: installed.length,
    catalog: catalog.length,
    waiting,
    memory,
    models: models.data.map((m) => m.id),
    receipts: receipts ? { verified: receipts.verified, count: receipts.count, head: receipts.receipts.at(-1)?.hash ?? '' } : null,
  };
}

export function Home({ go }: { go: (p: PagePath) => void }) {
  const [s, setS] = useState<Summary | null>(null);
  useEffect(() => {
    let live = true;
    load().then((x) => live && setS(x));
    return () => {
      live = false;
    };
  }, []);
  const link = (p: PagePath, text: string) => (
    <a href={p} onClick={(e) => (e.preventDefault(), go(p))}>
      {text}
    </a>
  );
  return (
    <>
      <section className="f-street hero" aria-labelledby="page-title">
        <div>
          <h1 id="page-title">Fraymus</h1>
          <p>What's on this box right now.</p>
          {s && s.waiting > 0 && (
            <button className="f-btn" onClick={() => go('/approvals')}>{s.waiting === 1 ? '1 thing waits for you' : `${s.waiting} things wait for you`}</button>
          )}
        </div>
      </section>
      {!s ? (
        <p className="muted pad">Loading…</p>
      ) : (
        <div className="stand">
          <section className="f-ticket" data-testid="home-waiting">
            <span className="f-pay">{s.waiting}</span>
            <b>Waiting for you</b>
            <em>{s.waiting === 1 ? 'An agent action waits' : 'Agent actions wait'} for your Approve.</em>
            <p>{link('/approvals', 'Open approvals')}</p>
          </section>
          <section className="board" data-testid="home-apps">
            <h2>Apps</h2>
            <p className="f-big">{s.installed}</p>
            <p>installed, of {s.catalog} in the catalog</p>
            <div className="f-meter" aria-hidden="true"><i style={{ width: `${(100 * s.installed) / Math.max(1, s.catalog)}%` }} /></div>
            <p>{link('/apps', 'Open apps')}</p>
          </section>
          <section className="board" data-testid="home-models">
            <h2>Models and memory</h2>
            {s.models.length ? s.models.map((m) => <p className="f-row" key={m}><b>{m}</b></p>) : <p className="muted">No model routes yet.</p>}
            <div data-testid="home-memory">
              <p>Hindsight: {!s.memory?.hindsight.configured ? 'not set up' : s.memory.hindsight.healthy ? `answering (bank ${s.memory.hindsight.bank})` : 'not answering'}</p>
              <p>flygnn: {!s.memory?.flygnn.configured ? 'not set up' : s.memory.flygnn.healthy ? 'answering' : 'not answering'}</p>
            </div>
            <p>{link('/chat', 'Open chat')}</p>
          </section>
          <section className="slip-hold" data-testid="home-receipts">
            {s.receipts ? (
              <div className={s.receipts.verified ? 'f-slip' : 'f-slip out'}>
                <b><span>Receipts</span><span>{s.receipts.count}</span></b>
                <hr />
                <p>
                  {s.receipts.count} signed receipts, {s.receipts.verified ? 'chain verified' : 'chain does NOT verify'}
                  {s.receipts.head ? `, newest ${short(s.receipts.head)}` : ''}.
                </p>
              </div>
            ) : (
              <p className="muted">Could not read the receipts.</p>
            )}
          </section>
        </div>
      )}
    </>
  );
}
