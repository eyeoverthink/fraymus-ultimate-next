// The shell against a real core (step 3 to 11 together): sign in through the page, approve a held
// agent action and see its receipts, and open the Scott OS workspace from the core's own routes.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { App } from '../src/App.tsx';
import { setCsrf, setFetch } from '../src/api.ts';

// Node's own modules without an import, so the page's bundler leaves them alone.
const fs = process.getBuiltinModule('node:fs');
const os = process.getBuiltinModule('node:os');
const path = process.getBuiltinModule('node:path');
const cp = process.getBuiltinModule('node:child_process');

const PASSWORD = 'correct horse battery staple';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fraymus-web-'));
let proc: ReturnType<typeof cp.spawn>;
let base = '';
let cookie = '';
const ran = () => (fs.existsSync(path.join(dir, 'ran.log')) ? fs.readFileSync(path.join(dir, 'ran.log'), 'utf8').trim().split('\n') : []);

beforeAll(async () => {
  // From the repo root (npm run test:web) or from packages/web.
  const script = ['packages/web/test/serve-core.mts', 'test/serve-core.mts'].map((p) => path.resolve(p)).find((p) => fs.existsSync(p))!;
  proc = cp.spawn(process.execPath, ['--disable-warning=ExperimentalWarning', script, dir], { stdio: ['ignore', 'pipe', 'inherit'] });
  base = await new Promise<string>((resolve, reject) => {
    let buf = '';
    proc.stdout!.on('data', (d: Buffer) => {
      buf += d;
      if (buf.includes('\n')) resolve(buf.split('\n')[0].trim());
    });
    proc.on('exit', (c) => reject(new Error(`the core exited ${c}`)));
  });
  // The browser: same origin as the core, with a cookie jar.
  setFetch((async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
    if (cookie) headers.cookie = cookie;
    const res = await fetch(new URL(String(input), base), { ...init, headers });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return res;
  }) as typeof fetch);
  setCsrf(null);
});

afterAll(async () => {
  const done = new Promise((r) => proc.once('exit', r));
  if (proc.exitCode === null) {
    proc.kill('SIGTERM');
    await done;
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the shell on a real core', () => {
  it('makes the owner account, then an approval shows its receipts and Approve runs the action', async () => {
    render(<App />);
    expect(await screen.findByRole('form', { name: 'Make the owner account' })).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Name'), 'vaughn');
    await userEvent.type(screen.getByLabelText('Password'), PASSWORD);
    await userEvent.click(screen.getByRole('button', { name: 'Make the account' }));
    expect(await screen.findByText('Sign out')).toBeTruthy();

    // An agent job that waits: run_shell always asks.
    const csrf = (await (await fetch(base + '/api/me', { headers: { cookie } })).json()).csrf;
    const h = { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' };
    const pid = (await (await fetch(base + '/api/agent/projects', { method: 'POST', headers: h, body: JSON.stringify({ title: 'Chores', budget: 5 }) })).json()).id;
    const job = (await (await fetch(`${base}/api/agent/projects/${pid}/jobs`, { method: 'POST', headers: h, body: JSON.stringify({ tool: 'run_shell', args: { command: 'ls' } }) })).json()).id;
    for (let i = 0; i < 100 && (await (await fetch(`${base}/api/agent/projects/${pid}/jobs/${job}`, { headers: h })).json()).status !== 'approval'; i++) await new Promise((r) => setTimeout(r, 10));

    await userEvent.click(screen.getByRole('link', { name: 'Approvals' }));
    expect(await screen.findByText('1 waiting for your decision.')).toBeTruthy();
    const card = screen.getByTestId(`job-${job}`);
    expect(within(card).getByText(/runs a shell command/, { selector: 'p' })).toBeTruthy();
    const receipts = await within(card).findByLabelText(`Receipts for job ${job.slice(0, 8)}`);
    await waitFor(() => expect(within(receipts).getByText('Signed chain verified')).toBeTruthy());
    expect(within(receipts).getByText('INTENT')).toBeTruthy();
    expect(within(receipts).getByText('HELD')).toBeTruthy();
    expect(ran()).toEqual([]);

    await userEvent.click(within(card).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(ran()).toEqual(['run_shell']));
    await waitFor(() => expect(screen.getByText('Nothing waits for you.')).toBeTruthy());
  });

  it('the Scott OS workspace loads from the core, signed and verified', async () => {
    history.replaceState(null, '', '/workspace');
    render(<App />);
    const frame = await screen.findByTestId('scott-os');
    const text = () => (frame.querySelector('[data-scott-os-host]') as HTMLElement | null)?.shadowRoot?.querySelector('[data-scott-os-mount]')?.textContent ?? '';
    await waitFor(() => {
      expect(text()).toContain("Explain Tuesday's outage to customers");
      expect(text()).toContain('Chain verified');
      expect(text()).toContain('Timeline · proof');
    }, { timeout: 8000 });
  }, 15000);
});
