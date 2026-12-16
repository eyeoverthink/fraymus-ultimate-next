import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { PagePath } from '../router.ts';
import { Page, Panel, short } from '../ui.tsx';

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
    <Page title="Home" lead="What's on this box right now.">
      {!s ? (
        <p className="muted">Loading…</p>
      ) : (
        <div className="cards">
          <Panel title="Waiting for you" testId="home-waiting">
            <p className="big">{s.waiting}</p>
            <p>{s.waiting === 1 ? 'An agent action waits' : 'Agent actions wait'} for your Approve. {link('/approvals', 'Open approvals')}</p>
          </Panel>
          <Panel title="Apps" testId="home-apps">
            <p className="big">{s.installed}</p>
            <p>
              installed, of {s.catalog} in the catalog. {link('/apps', 'Open apps')}
            </p>
          </Panel>
          <Panel title="Memory" testId="home-memory">
            <p>Hindsight: {!s.memory?.hindsight.configured ? 'not set up' : s.memory.hindsight.healthy ? `answering (bank ${s.memory.hindsight.bank})` : 'not answering'}</p>
            <p>flygnn: {!s.memory?.flygnn.configured ? 'not set up' : s.memory.flygnn.healthy ? 'answering' : 'not answering'}</p>
          </Panel>
          <Panel title="Models" testId="home-models">
            {s.models.length ? <p>{s.models.join(', ')}</p> : <p className="muted">No model routes yet.</p>}
            <p>{link('/chat', 'Open chat')}</p>
          </Panel>
          <Panel title="Receipts" testId="home-receipts">
            {s.receipts ? (
              <p>
                {s.receipts.count} signed receipts, {s.receipts.verified ? 'chain verified' : 'chain does NOT verify'}
                {s.receipts.head ? `, newest ${short(s.receipts.head)}` : ''}.
              </p>
            ) : (
              <p className="muted">Could not read the receipts.</p>
            )}
          </Panel>
        </div>
      )}
    </Page>
  );
}
