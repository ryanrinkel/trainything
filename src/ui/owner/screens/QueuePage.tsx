/**
 * One queue (plan §12 D1): the header everything hangs off, and the three
 * tabs. The data is loaded once here and handed down, so switching tabs costs
 * nothing and the live poll keeps running across the switch.
 *
 * The handle in the URL is the link name (slug). Queue ids stay out of sight
 * (the CLI's `list` convention): the owner and the reviewer talk about the
 * same short name.
 */
import type { ReactNode } from 'react';
import type { QueueStatusResponse } from '../../../core/model.js';
import { Link } from '../components/Link.js';
import { StatusPill } from '../components/Pill.js';
import { groupDigits, shortDate } from '../format.js';
import { queuePath, type Tab } from '../router.js';
import { useQueue } from '../useQueue.js';
import { Judgments } from './Judgments.js';
import { Overview } from './Overview.js';
import { Settings } from './Settings.js';

function TabLink({
  slug,
  tab,
  current,
  children,
}: {
  slug: string;
  tab: Tab;
  current: Tab;
  children: ReactNode;
}) {
  const active = tab === current;
  return (
    <Link
      href={queuePath(slug, tab)}
      className={`o-tab${active ? ' o-tab-active' : ''}`}
      ariaCurrent={active ? 'page' : undefined}
    >
      {children}
    </Link>
  );
}

function LiveDot({ status, live }: { status: QueueStatusResponse | null; live: boolean }) {
  if (status === null || status.status !== 'open') return null;
  return (
    <span className={`o-live${live ? '' : ' o-live-paused'}`} title={live ? 'Updating live' : 'Paused'}>
      <span className="o-live-dot" aria-hidden="true" />
      {live ? 'live' : 'paused'}
    </span>
  );
}

export function QueuePage({ slug, tab }: { slug: string; tab: Tab }) {
  const state = useQueue(slug);
  const { detail, status, loading, error, live } = state;

  if (loading && detail === null) {
    return (
      <main className="o-main">
        <p className="muted">Loading...</p>
      </main>
    );
  }

  if (detail === null) {
    return (
      <main className="o-main">
        <div className="o-card o-empty">
          <h1 className="title">No queue called {slug}</h1>
          <p className="muted">{error ?? 'It may have been removed, or the link name changed.'}</p>
          <Link href="/" className="btn">
            Back to the queues
          </Link>
        </div>
      </main>
    );
  }

  const queue = detail.queue;
  const handle = queue.share_token ?? queue.id;
  const judgments = status?.judgments ?? 0;

  return (
    <main className="o-main">
      <div className="o-queue-head">
        <div className="o-queue-titles">
          <h1 className="title">{queue.title}</h1>
          <div className="o-queue-meta">
            <span className="o-row-slug">{queue.share_token ?? queue.id}</span>
            <StatusPill status={queue.status} done={status?.done ?? false} />
            <span className="muted">{queue.project}</span>
            <span className="muted">created {shortDate(queue.created_at)}</span>
            <LiveDot status={status} live={live} />
          </div>
        </div>
      </div>

      <nav className="o-tabs" aria-label="Queue sections">
        <TabLink slug={handle} tab="overview" current={tab}>
          Overview
        </TabLink>
        <TabLink slug={handle} tab="settings" current={tab}>
          Settings
        </TabLink>
        <TabLink slug={handle} tab="judgments" current={tab}>
          Judgments{judgments > 0 ? ` · ${groupDigits(judgments)}` : ''}
        </TabLink>
      </nav>

      {error === null ? null : <p className="o-error">{error}</p>}

      {tab === 'overview' ? (
        <Overview handle={handle} state={state} />
      ) : tab === 'settings' ? (
        <Settings handle={handle} state={state} />
      ) : (
        <Judgments state={state} />
      )}
    </main>
  );
}
