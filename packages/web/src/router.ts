import { useEffect, useState } from 'react';

export const PAGES = [
  { path: '/', label: 'Home' },
  { path: '/apps', label: 'Apps' },
  { path: '/library', label: 'Library' },
  { path: '/maps', label: 'Maps' },
  { path: '/chat', label: 'Chat' },
  { path: '/approvals', label: 'Approvals' },
  { path: '/workspace', label: 'Workspace' },
  { path: '/devices', label: 'Devices' },
] as const;
export type PagePath = (typeof PAGES)[number]['path'];

export const known = (p: string): PagePath => (PAGES.some((x) => x.path === p) ? (p as PagePath) : '/');

/** Path-based pages without a router library: links are real links, clicks stay in the app. */
export function usePath(initial?: string): [PagePath, (p: PagePath) => void] {
  const [path, setPath] = useState<PagePath>(known(initial ?? (typeof location === 'undefined' ? '/' : location.pathname)));
  useEffect(() => {
    const on = () => setPath(known(location.pathname));
    addEventListener('popstate', on);
    return () => removeEventListener('popstate', on);
  }, []);
  const go = (p: PagePath) => {
    if (p !== path) history.pushState(null, '', p);
    setPath(p);
    if (typeof scrollTo === 'function' && !/jsdom/i.test(navigator.userAgent)) scrollTo(0, 0);
  };
  return [path, go];
}
