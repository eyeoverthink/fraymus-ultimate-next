import { useMemo, useState } from 'react';
// The Scott OS workspace (eyeoverthink/Scott-OS-v1), vendored for the core; React comes from this app.
import { ScottOS, httpHost } from '../../../core/vendor/scott-os/scott-os.js';
import { scottFetch } from '../api.ts';
import { Page } from '../ui.tsx';

const VIEWS = [
  { id: 'workspace', label: 'Workspace' },
  { id: 'cast', label: 'Cast' },
  { id: 'pocket', label: 'Pocket' },
] as const;

export function Workspace({ projectId = 'box' }: { projectId?: string }) {
  const [view, setView] = useState<(typeof VIEWS)[number]['id']>('workspace');
  const host = useMemo(() => httpHost('/api/scott/projects', { projectId, fetch: scottFetch }), [projectId]);
  return (
    <Page title="Workspace" lead="Scott OS: intent, review cards and a signed proof timeline. It runs inside the box, behind your sign-in.">
      <div className="segmented" role="tablist" aria-label="Scott OS screen">
        {VIEWS.map((v) => (
          <button key={v.id} role="tab" aria-selected={view === v.id} className={view === v.id ? 'seg on' : 'seg'} onClick={() => setView(v.id)}>
            {v.label}
          </button>
        ))}
      </div>
      <div className="scott" data-testid="scott-os">
        <ScottOS host={host} view={view} />
      </div>
    </Page>
  );
}
