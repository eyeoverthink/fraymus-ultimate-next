// The shell against a stand-in core: what each page shows, and what it sends.
import { describe, expect, it } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { App } from '../src/App.tsx';
import { fakeCore } from './fake.ts';

const base = {
  'GET /api/installed': [{ appId: 'nomad_kiwix_server', status: 'running', image: 'kiwix', updateAvailable: false }],
  'GET /api/apps': [
    { id: 'nomad_kiwix_server', name: 'Kiwix', description: 'Offline Wikipedia' },
    { id: 'nomad_agent_factory', name: 'Agent Factory', description: 'Agent workspaces', sourceRepo: 'https://github.com/eyeoverthink/agent-factory' },
    { id: 'nomad_ollama', name: 'Ollama', description: 'Local models' },
  ],
  'GET /api/agent/projects': { projects: [{ id: 'p1' }] },
  'GET /api/agent/projects/p1/jobs': {
    jobs: [
      {
        id: 'job-aaaa1111', project: 'p1', text: '', tool: 'memory_retain', profile: 'duet', mode: 'supervised', status: 'approval', created: 2,
        steps: [{ id: 'step-1', tool: 'memory_retain', status: 'approval', risk: 'high', reason: 'stores a memory every agent on this box will read', expires: Date.now() + 60_000 }],
      },
      { id: 'job-bbbb2222', project: 'p1', text: '', tool: 'memory_recall', profile: 'duet', mode: 'supervised', status: 'done', created: 1, steps: [{ id: 's0', tool: 'memory_recall', status: 'done', risk: 'low', reason: 'reads' }] },
    ],
  },
  'GET /api/agent/projects/p1/jobs/:id/receipts': (_b: unknown, path: string) =>
    path.includes('aaaa')
      ? { verified: true, receipts: [
          { seq: 7, type: 'INTENT', what: 'job job-aaaa1111 queued: tool memory_retain, profile duet, mode supervised', who: 'vaughn', at: '', hash: 'abcdef1234567890' },
          { seq: 8, type: 'HELD', what: 'job job-aaaa1111 memory_retain waits for approval (stores a memory every agent on this box will read)', who: 'vaughn', at: '', hash: '1234567890abcdef' },
        ] }
      : { verified: true, receipts: [] },
  'GET /api/memory': { hindsight: { configured: true, healthy: true, bank: 'fraymus' }, flygnn: { configured: false } },
  'GET /v1/models': { data: [{ id: 'fraymus-local', local_only: true }] },
  'GET /api/receipts': { verified: true, count: 12, receipts: [{ hash: 'feedbeef00112233' }] },
};

const go = (path: string) => history.replaceState(null, '', path);

describe('signed out', () => {
  it('every page still says what it is, and asks you to sign in', async () => {
    fakeCore(base, { signedIn: false });
    for (const [path, title] of [['/', 'Home'], ['/apps', 'Apps'], ['/library', 'Library'], ['/maps', 'Maps'], ['/chat', 'Chat'], ['/approvals', 'Approvals'], ['/workspace', 'Workspace'], ['/devices', 'Devices']]) {
      go(path);
      const { unmount } = render(<App />);
      expect(screen.getByRole('heading', { level: 1, name: title })).toBeTruthy();
      expect(await screen.findByRole('form', { name: 'Sign in' })).toBeTruthy();
      expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/', '/', '/apps', '/library', '/maps', '/chat', '/approvals', '/workspace', '/devices']);
      unmount();
    }
  });

  it('signing in sends the name and password, then the page loads with the CSRF token kept', async () => {
    const { calls } = fakeCore(base, { signedIn: false });
    render(<App />);
    await userEvent.type(await screen.findByLabelText('Name'), 'vaughn');
    await userEvent.type(screen.getByLabelText('Password'), 'correct horse battery staple');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(calls.find((c) => c.path === '/api/login')!.body).toEqual({ username: 'vaughn', password: 'correct horse battery staple' });
    expect(await screen.findByText('Sign out')).toBeTruthy();
    expect(await screen.findByTestId('home-waiting')).toBeTruthy();
  });
});

describe('signed in', () => {
  it('Home sums up the box: what waits, apps, memory, models, receipts', async () => {
    fakeCore(base);
    render(<App />);
    const waiting = await screen.findByTestId('home-waiting');
    expect(within(waiting).getByText('1')).toBeTruthy();
    expect(within(screen.getByTestId('home-apps')).getByText(/installed, of 3 in the catalog/)).toBeTruthy();
    expect(within(screen.getByTestId('home-memory')).getByText('Hindsight: answering (bank fraymus)')).toBeTruthy();
    expect(within(screen.getByTestId('home-models')).getByText('fraymus-local')).toBeTruthy();
    expect(within(screen.getByTestId('home-receipts')).getByText(/12 signed receipts, chain verified, newest feedbeef/)).toBeTruthy();
    await userEvent.click(within(waiting).getByRole('link', { name: 'Open approvals' }));
    expect(location.pathname).toBe('/approvals');
    expect(await screen.findByRole('heading', { level: 1, name: 'Approvals' })).toBeTruthy();
  });

  it('Apps lists the catalog with what is installed, filters, and installs with the CSRF token', async () => {
    const { calls } = fakeCore({ ...base, 'POST /api/apps/:id/install': { id: 'job-12345678' } });
    go('/apps');
    render(<App />);
    const ollama = await screen.findByTestId('app-nomad_ollama');
    expect(within(screen.getByTestId('app-nomad_kiwix_server')).getByText('running')).toBeTruthy();
    expect(within(screen.getByTestId('app-nomad_agent_factory')).getByText('needs your gate PASS')).toBeTruthy();
    await userEvent.click(within(ollama).getByRole('button', { name: 'Install' }));
    const sent = calls.find((c) => c.path === '/api/apps/nomad_ollama/install')!;
    expect(sent.method).toBe('POST');
    expect(sent.headers['x-csrf-token']).toBe('csrf-1');
    expect(await screen.findByText('Ollama: install started (job job-1234).')).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Search apps'), 'wiki');
    expect(screen.queryByTestId('app-nomad_ollama')).toBeNull();
    expect(screen.getByTestId('app-nomad_kiwix_server')).toBeTruthy();
  });

  it('Approvals shows what waits with its reason and receipts, and Approve sends that step', async () => {
    const { calls } = fakeCore({ ...base, 'POST /api/agent/projects/p1/jobs/job-aaaa1111/decide': { id: 'job-aaaa1111' } });
    go('/approvals');
    render(<App />);
    expect(await screen.findByText('1 waiting for your decision.')).toBeTruthy();
    const job = screen.getByTestId('job-job-aaaa1111');
    expect(within(job).getByText(/stores a memory every agent on this box will read/, { selector: 'p' })).toBeTruthy();
    expect(within(job).getByText('high risk')).toBeTruthy();
    const receipts = await within(job).findByLabelText('Receipts for job job-aaaa');
    expect(within(receipts).getByText('Signed chain verified')).toBeTruthy();
    expect(within(receipts).getByText('#7')).toBeTruthy();
    expect(within(receipts).getByText('HELD')).toBeTruthy();
    expect(receipts.textContent).toContain('12345678');
    await userEvent.click(within(job).getByRole('button', { name: 'Approve' }));
    const d = calls.find((c) => c.path.endsWith('/decide'))!;
    expect(d.body).toEqual({ step: 'step-1', approve: true });
    expect(d.headers['x-csrf-token']).toBe('csrf-1');
  });

  it('Library searches your documents and the offline library', async () => {
    const { calls } = fakeCore({
      ...base,
      'GET /api/knowledge': { documents: [{ source: 'water.md', chunks: 3, active: true }] },
      'POST /api/knowledge/search': { chunks: [{ text: 'Boil water for one minute.', score: 0.81, metadata: { source: 'water.md' } }] },
      'GET /api/library/search': { page: { text: 'Water purification is the process…', score: 1 } },
    });
    go('/library');
    render(<App />);
    expect(await screen.findByText('water.md')).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Search the library'), 'boil water');
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('Boil water for one minute.')).toBeTruthy();
    expect(screen.getByText('Water purification is the process…')).toBeTruthy();
    expect(calls.find((c) => c.path === '/api/knowledge/search')!.body).toEqual({ query: 'boil water' });
    expect(calls.some((c) => c.path === '/api/library/search?q=boil%20water')).toBe(true);
  });

  it('Maps answers a place question from the offline maps', async () => {
    fakeCore({ ...base, 'GET /api/places': { answer: { text: 'Leith is a port district of Edinburgh.' } } });
    go('/maps');
    render(<App />);
    await userEvent.type(await screen.findByLabelText('Ask about a place'), 'Where is Leith?');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText('Leith is a port district of Edinburgh.')).toBeTruthy();
  });

  it('Chat builds the prompt from your knowledge, then asks the chosen route', async () => {
    const { calls } = fakeCore({
      ...base,
      'POST /api/knowledge/context': (b: any) => ({ messages: [{ role: 'system', content: 'Context: boil water.' }, ...b.messages] }),
      'POST /v1/chat/completions': { choices: [{ message: { content: 'Boil it for a minute.' } }] },
    });
    go('/chat');
    render(<App />);
    expect(await screen.findByRole('option', { name: 'fraymus-local (local only)' })).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Message'), 'Is my water safe?');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Boil it for a minute.')).toBeTruthy();
    const sent = calls.find((c) => c.path === '/v1/chat/completions')!.body;
    expect(sent.model).toBe('fraymus-local');
    expect(sent.messages[0]).toEqual({ role: 'system', content: 'Context: boil water.' });
  });
});

describe('step 16: phone and desktop', () => {
  it('offline, the installed app opens and says it cannot reach the box, with a way to try again', async () => {
    const { setFetch } = await import('../src/api.ts');
    let up = false;
    setFetch((async (input: RequestInfo | URL) => {
      if (!up) throw new TypeError('Failed to fetch');
      const path = String(input);
      return new Response(JSON.stringify(path === '/api/me' ? { error: 'Sign in first.' } : { needsSetup: false }), { status: path === '/api/me' ? 401 : 200 });
    }) as typeof fetch);
    go('/chat');
    const { unmount } = render(<App />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Can't reach the box/);
    up = true;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('form', { name: 'Sign in' })).toBeTruthy();
    unmount();
  });

  it('Devices shows where phones reach the box, the CA fingerprint to check, and signs a phone out', async () => {
    let sessions = [
      { id: 'aaaaaaaaaaaaaaaa', user: 'vaughn', device: 'Mac, Safari', via: 'local', signedInAt: '2026-12-16T18:00:00Z', lastSeenAt: null, expiresAt: '2026-12-17T06:00:00Z', current: true },
      { id: 'bbbbbbbbbbbbbbbb', user: 'vaughn', device: 'iPhone, Safari', via: 'lan', signedInAt: '2026-12-16T18:05:00Z', lastSeenAt: '2026-12-16T18:06:00Z', expiresAt: '2026-12-17T06:05:00Z', current: false },
    ];
    const fp = 'AB:CD:' + '00:'.repeat(29) + 'EF';
    const { calls } = fakeCore({
      ...base,
      'GET /api/lan': { enabled: true, port: 8443, urls: ['https://box.local:8443', 'https://192.168.1.20:8443'], caFingerprint: fp, caNames: ['box.local'], names: ['box.local'], addresses: ['192.168.1.20'], certificateValidTo: '2028-01-17T00:00:00Z', warnings: [], caDownload: '/fraymus-ca.crt' },
      'GET /api/sessions': () => ({ sessions }),
      'DELETE /api/sessions/:id': (_b: unknown, path: string) => {
        sessions = sessions.filter((x) => !path.endsWith(x.id));
        return { ok: true, current: false };
      },
    });
    go('/devices');
    const { unmount } = render(<App />);
    expect((await screen.findByTestId('fingerprint')).textContent).toBe(fp);
    const lan = screen.getByTestId('lan');
    expect(within(lan).getByText('https://box.local:8443')).toBeTruthy();
    expect(within(lan).getByRole('link', { name: "the box's certificate" }).getAttribute('href')).toBe('/fraymus-ca.crt');
    const phone = await screen.findByTestId('session-bbbbbbbbbbbbbbbb');
    expect(phone.textContent).toMatch(/iPhone, Safari.*over the network/);
    await userEvent.click(within(phone).getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(screen.queryByTestId('session-bbbbbbbbbbbbbbbb')).toBeNull());
    const del = calls.find((c) => c.method === 'DELETE');
    expect(del?.path).toBe('/api/sessions/bbbbbbbbbbbbbbbb');
    expect(del?.headers['x-csrf-token']).toBe('csrf-1');
    unmount();
  });

  it('Devices explains how to turn the network on when it is off', async () => {
    fakeCore({ ...base, 'GET /api/lan': { enabled: false, port: 8443 }, 'GET /api/sessions': { sessions: [] } });
    go('/devices');
    const { unmount } = render(<App />);
    await waitFor(() => expect(screen.getByTestId('lan').textContent).toMatch(/install\.sh --lan/));
    unmount();
  });
});
