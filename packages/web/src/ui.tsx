import type { ReactNode } from 'react';

export function Page({ title, lead, children, wide }: { title: string; lead: string; children: ReactNode; wide?: boolean }) {
  return (
    <section className={wide ? 'page wide' : 'page'} aria-labelledby="page-title">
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
    <section className="board" data-testid={testId}>
      <h2>{title}</h2>
      <div>{children}</div>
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
