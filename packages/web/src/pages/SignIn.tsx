import { useState, type FormEvent } from 'react';
import { api, setCsrf, type Me } from '../api.ts';
import { Problem } from '../ui.tsx';

/** Sign in, or make the owner account the first time (the core allows that only from this machine). */
export function SignIn({ needsSetup, onSignedIn }: { needsSetup: boolean; onSignedIn: (me: Me) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const out = await api<{ username: string; role: Me['role']; csrf: string }>('POST', needsSetup ? '/api/setup' : '/api/login', { username, password });
      setCsrf(out.csrf);
      onSignedIn({ name: out.username, role: out.role ?? 'owner', csrf: out.csrf });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="signin f-panel" onSubmit={submit} aria-label={needsSetup ? 'Make the owner account' : 'Sign in'}>
      <h2>{needsSetup ? 'Make the owner account' : 'Sign in to your box'}</h2>
      <p className="muted">
        {needsSetup ? 'No one owns this box yet. This works only from the machine it runs on.' : 'Everything here stays on your box. Sign in to see it.'}
      </p>
      <label className="field">
        Name
        <input className="f-field" name="username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
      </label>
      <label className="field">
        Password
        <input className="f-field" name="password" type="password" autoComplete={needsSetup ? 'new-password' : 'current-password'} minLength={needsSetup ? 12 : 1} value={password} onChange={(e) => setPassword(e.target.value)} required />
      </label>
      <button className="f-btn" type="submit" disabled={busy}>
        {needsSetup ? 'Make the account' : 'Sign in'}
      </button>
      <Problem error={error} />
    </form>
  );
}
