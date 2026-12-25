import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { Problem } from '../ui.tsx';

type Msg = { role: 'user' | 'assistant' | 'system'; content: string };

export function Chat() {
  const [models, setModels] = useState<Array<{ id: string; local_only?: boolean }>>([]);
  const [model, setModel] = useState('');
  const [useKnowledge, setUseKnowledge] = useState(true);
  const [log, setLog] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    api<{ data: Array<{ id: string; local_only?: boolean }> }>('GET', '/v1/models')
      .then((m) => {
        setModels(m.data);
        setModel(m.data[0]?.id ?? '');
      })
      .catch(setError);
  }, []);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!text.trim() || !model) return;
    const next: Msg[] = [...log, { role: 'user', content: text.trim() }];
    setLog(next);
    setText('');
    setBusy(true);
    setError(null);
    try {
      const messages = useKnowledge ? (await api<{ messages: Msg[] }>('POST', '/api/knowledge/context', { model, messages: next })).messages : next;
      const out = await api<{ choices: Array<{ message: { content: string } }> }>('POST', '/v1/chat/completions', { model, messages });
      setLog([...next, { role: 'assistant', content: out.choices[0]?.message?.content ?? '' }]);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="f-street talk" aria-labelledby="page-title">
      <div>
        <h1 id="page-title">Chat</h1>
        <p>Talk to a model route through the box's gateway. A local-only route never falls back to the cloud.</p>
        <label className="pick">
          Model
          <select className="f-field" aria-label="Model" value={model} onChange={(e) => setModel(e.target.value)}>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id}
                {m.local_only ? ' (local only)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="tick">
          <input type="checkbox" checked={useKnowledge} onChange={(e) => setUseKnowledge(e.target.checked)} /> Use my documents and the offline library
        </label>
        {!models.length && <p>No model routes yet. Set one up under the model gateway.</p>}
      </div>
      <div className="f-phone">
        <div className="f-screen">
          <h2>{model || 'Messages'}</h2>
          <ol className="f-log" aria-label="Conversation">
            {log.map((m, i) => (
              <li key={i} className={m.role === 'user' ? 'f-say me' : 'f-say'}>{m.content}</li>
            ))}
            {busy && <li className="f-say">…</li>}
          </ol>
          <form className="type" onSubmit={send}>
            <input className="f-field" aria-label="Message" placeholder="Ask something" value={text} onChange={(e) => setText(e.target.value)} />
            <button className="f-btn" type="submit" disabled={busy || !model}>{busy ? 'Wait' : 'Send'}</button>
          </form>
        </div>
      </div>
      <Problem error={error} />
    </section>
  );
}
