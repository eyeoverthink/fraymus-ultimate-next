import type { ReactNode } from 'react';

export function Page({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <section className="page" aria-labelledby="page-title">
      <header className="page-head">
        <h1 id="page-title">{title}</h1>
        <p className="muted">{lead}</p>
      </header>
      {children}
    </section>
  );
}

export function Panel({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section className="widget" data-testid={testId}>
      <h2 className="widget-title">{title}</h2>
      <div className="widget-body">{children}</div>
    </section>
  );
}

export function Problem({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p className="err" role="alert">
      {error instanceof Error ? error.message : String(error)}
    </p>
  );
}

export const short = (h: string) => (h ? h.replace(/^0x/, '').slice(0, 8) : '');
