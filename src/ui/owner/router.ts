/**
 * The dashboard's router (plan §12, "Tech"): four routes, the History API and
 * no dependency.
 *
 *   /                     the queue list
 *   /q/<slug>             one queue, Overview
 *   /q/<slug>/settings    the same queue, Settings
 *   /q/<slug>/judgments   the same queue, Judgments
 *
 * The server serves `owner.html` at `/` and `/q/*`, so a reload on any of
 * these lands back on the same screen. The handle in the path is always the
 * slug (the link name); queue ids are never shown to a person.
 */
import { useEffect, useState } from 'react';

export type Tab = 'overview' | 'settings' | 'judgments';

export type Route =
  | { name: 'list' }
  | { name: 'queue'; slug: string; tab: Tab }
  | { name: 'unknown'; path: string };

/** Pure: a pathname in, a route out. */
export function parseRoute(pathname: string): Route {
  const path = pathname.replace(/\/+$/, '');
  if (path === '' || path === '/') return { name: 'list' };

  const match = /^\/q\/([^/]+)(?:\/([^/]+))?$/.exec(path);
  if (match?.[1]) {
    const slug = decodeURIComponent(match[1]);
    const rest = match[2];
    if (rest === undefined) return { name: 'queue', slug, tab: 'overview' };
    if (rest === 'settings' || rest === 'judgments') return { name: 'queue', slug, tab: rest };
    return { name: 'unknown', path: pathname };
  }

  return { name: 'unknown', path: pathname };
}

/** The path for a tab, so links and `replaceState` agree on one spelling. */
export function queuePath(slug: string, tab: Tab = 'overview'): string {
  const base = `/q/${encodeURIComponent(slug)}`;
  return tab === 'overview' ? base : `${base}/${tab}`;
}

const listeners = new Set<() => void>();

function announce(): void {
  for (const listener of listeners) listener();
}

export function navigate(href: string, opts?: { replace?: boolean }): void {
  if (opts?.replace === true) window.history.replaceState(null, '', href);
  else window.history.pushState(null, '', href);
  announce();
}

/** Re-renders on pushState and on the back button alike. */
export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.pathname));

  useEffect(() => {
    const update = (): void => setRoute(parseRoute(window.location.pathname));
    listeners.add(update);
    window.addEventListener('popstate', update);
    update();
    return () => {
      listeners.delete(update);
      window.removeEventListener('popstate', update);
    };
  }, []);

  return route;
}

/** True while the tab is in front, which is when polling is worth its cost. */
export function useVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const update = (): void => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return visible;
}
