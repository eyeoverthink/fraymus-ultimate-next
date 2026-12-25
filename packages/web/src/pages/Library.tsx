import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { Page, Panel, Problem } from '../ui.tsx';

type Doc = { source: string; chunks: number; active: boolean };
type Chunk = { text: string; score: number; metadata?: { source?: string; article_title?: string } };

export function Library() {
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [q, setQ] = useState('');
  const [chunks, setChunks] = useState<Chunk[] | null>(null);
  const [page, setPage] = useState<Chunk | null | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    api<{ documents: Doc[] | null }>('GET', '/api/knowledge')
      .then((k) => setDocs(k.documents ?? []))
      .catch(setError);
  }, []);

  async function search(e: FormEvent) {
    e.preventDefault();
    if (!q.trim()) return;
    setError(null);
    try {
      const [s, l] = await Promise.all([
        api<{ chunks: Chunk[] }>('POST', '/api/knowledge/search', { query: q }),
        api<{ page: Chunk | null }>('GET', `/api/library/search?q=${encodeURIComponent(q)}`).catch(() => ({ page: null })),
      ]);
      setChunks(s.chunks);
      setPage(l.page);
    } catch (err) {
      setError(err);
    }
  }

  return (
    <Page title="Library" lead="Your documents and the offline library. Searches stay on this box.">
      <form className="bar" onSubmit={search} role="search">
        <input type="search" className="f-field" aria-label="Search the library" placeholder="Ask your documents and the offline library" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="f-btn" type="submit">Search</button>
      </form>
      <Problem error={error} />
      <div className="cards">
        {chunks && (
          <Panel title="From your documents" testId="lib-chunks">
            {chunks.length ? (
              <ol className="hits">
                {chunks.map((c, i) => (
                  <li key={i}>
                    <span className="muted">{c.metadata?.article_title ?? c.metadata?.source ?? 'document'} · {c.score.toFixed(2)}</span>
                    <p>{c.text.slice(0, 400)}</p>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="muted">Nothing in your documents passes the relevance floor.</p>
            )}
          </Panel>
        )}
        {page !== undefined && (
          <Panel title="From the offline library" testId="lib-page">
            {page ? <p>{page.text.slice(0, 600)}</p> : <p className="muted">The offline library has no page for that.</p>}
          </Panel>
        )}
        <Panel title="Your documents" testId="lib-docs">
          {docs === null ? (
            <p className="muted">Loading…</p>
          ) : docs.length ? (
            <ul className="hits">
              {docs.map((d) => (
                <li key={d.source}>
                  {d.source} <span className="muted">· {d.chunks} chunks{d.active ? '' : ' · switched off'}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No documents yet.</p>
          )}
        </Panel>
      </div>
    </Page>
  );
}
