import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { Page, Panel, Problem } from '../ui.tsx';

export function Maps() {
  const [q, setQ] = useState('');
  const [answer, setAnswer] = useState<{ text: string } | null | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);

  async function ask(e: FormEvent) {
    e.preventDefault();
    if (!q.trim()) return;
    setError(null);
    try {
      setAnswer((await api<{ answer: { text: string } | null }>('GET', `/api/places?q=${encodeURIComponent(q)}`)).answer);
    } catch (err) {
      setError(err);
    }
  }

  return (
    <Page title="Maps" lead="Place questions answered from the offline maps on this box.">
      <form className="bar" onSubmit={ask} role="search">
        <input type="search" className="f-field" aria-label="Ask about a place" placeholder="Where is Leith?" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="f-btn" type="submit">Ask</button>
      </form>
      <Problem error={error} />
      {answer !== undefined && (
        <Panel title="Answer" testId="maps-answer">
          {answer ? <p>{answer.text}</p> : <p className="muted">The offline maps don't have that place, or no maps are downloaded yet.</p>}
        </Panel>
      )}
      <p className="muted">The map view itself comes with the maps app; this page answers place questions from the same files.</p>
    </Page>
  );
}
