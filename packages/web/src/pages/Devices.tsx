// Devices (step 16): reach the box from a phone or laptop on the same network, and see who is
// signed in where. The phone trusts the box only after you install the box's certificate authority
// on it, so the page shows that certificate's fingerprint: check it on the phone before installing.
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { Page, Panel, Problem } from '../ui.tsx';

type Lan =
  | { enabled: false; port: number }
  | { enabled: true; port: number; urls: string[]; caFingerprint: string; caNames: string[]; names: string[]; addresses: string[]; certificateValidTo: string; warnings: string[]; caDownload: string };
type Session = { id: string; user: string; device: string; via: 'local' | 'lan'; signedInAt: string; lastSeenAt: string | null; expiresAt: string; current: boolean };

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'not yet');

export function Devices({ onSignedOutHere }: { onSignedOutHere?: () => void }) {
  const [lan, setLan] = useState<Lan | null>(null);
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  async function refresh() {
    try {
      const [l, s] = await Promise.all([api<Lan>('GET', '/api/lan'), api<{ sessions: Session[] }>('GET', '/api/sessions')]);
      setLan(l);
      setSessions(s.sessions);
    } catch (e) {
      setError(e);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);

  async function signOut(s: Session) {
    setError(null);
    try {
      const r = await api<{ current: boolean }>('DELETE', `/api/sessions/${s.id}`);
      if (r.current) onSignedOutHere?.();
      else await refresh();
    } catch (e) {
      setError(e);
    }
  }

  return (
    <Page title="Devices" lead="Use the box from your phone or laptop on this network, and sign devices out.">
      <Problem error={error} />
      <Panel title="On your network" testId="lan">
        {lan === null ? (
          <p className="muted">Loading…</p>
        ) : !lan.enabled ? (
          <>
            <p>The box only answers this machine right now.</p>
            <p className="muted">
              To reach it from a phone or laptop on the same network, run <code>sudo deploy/install.sh --lan</code> on this machine (or set
              <code> lan.enabled</code> in the machine profile), then come back here.
            </p>
          </>
        ) : (
          <>
            <p>Open one of these on the phone or laptop:</p>
            <ul className="list" aria-label="Addresses">
              {lan.urls.map((u) => (
                <li key={u}>
                  <code>{u}</code>
                </li>
              ))}
            </ul>
            <p>
              The first time, the device has to trust the box. Download <a href={lan.caDownload}>the box's certificate</a> on the device
              (open the address above and add <code>/fraymus-ca.crt</code>), and before you install it, check that its SHA-256 fingerprint is:
            </p>
            <p data-testid="fingerprint">
              <code className="fingerprint">{lan.caFingerprint}</code>
            </p>
            <details>
              <summary>Installing it</summary>
              <ul>
                <li>
                  <strong>iPhone or iPad:</strong> open the file, then Settings › Profile Downloaded › Install. Then Settings › General › About ›
                  Certificate Trust Settings, and turn on full trust for "Fraymus box CA".
                </li>
                <li>
                  <strong>Android:</strong> Settings › Security › More security settings › Install from device storage › CA certificate, and pick
                  the file.
                </li>
                <li>
                  <strong>Mac:</strong> open the file in Keychain Access, open "Fraymus box CA", and set Trust to Always Trust.{' '}
                  <strong>Windows:</strong> open the file, Install Certificate, Local Machine, Trusted Root Certification Authorities.
                </li>
              </ul>
              <p className="muted">
                This certificate can only vouch for {lan.caNames.join(', ')} and private network addresses, so even if it were copied, it could
                not be used to pretend to be any other site.
              </p>
            </details>
            <p className="muted">
              Then sign in on the device. In the browser's menu, Add to Home Screen (iPhone) or Install app (Android, desktop Chrome and Edge)
              puts the box on the device like an app.
            </p>
            {lan.warnings.map((w) => (
              <p key={w} className="err">
                {w}
              </p>
            ))}
          </>
        )}
      </Panel>
      <Panel title="Signed in" testId="sessions">
        {sessions === null ? (
          <p className="muted">Loading…</p>
        ) : (
          <ul className="list" aria-label="Sessions">
            {sessions.map((s) => (
              <li key={s.id} className="f-line" data-testid={`session-${s.id}`}>
                <div className="row-main">
                  <strong>{s.device}</strong>
                  <span className="muted">
                    {s.user} · {s.via === 'lan' ? 'over the network' : 'on this machine'} · signed in {when(s.signedInAt)} · last seen {when(s.lastSeenAt)}
                    {s.current ? ' · this browser' : ''}
                  </span>
                </div>
                <button className="f-btn plain" onClick={() => void signOut(s)}>{s.current ? 'Sign out here' : 'Sign out'}</button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </Page>
  );
}
