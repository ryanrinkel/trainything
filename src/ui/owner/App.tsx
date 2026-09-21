/**
 * The owner dashboard (plan §12). Four screens over the same HTTP API the CLI
 * and the MCP server use:
 *
 *   /                     every queue, newest first
 *   /q/<slug>             one queue: links, progress, results
 *   /q/<slug>/settings    the twelve fields as a form, plus add-cards
 *   /q/<slug>/judgments   every card with every verdict and note
 *
 * It lives at the daemon's root, which means loopback: the owner cookie is
 * handed out only there (design §11.4), so a page that cannot get one is a
 * page opened somewhere else, and says so instead of failing per panel.
 */
import { useEffect, useState } from 'react';
import { isSessionLost, onSessionLost, startSession } from './api.js';
import { Link } from './components/Link.js';
import { QueueList } from './screens/QueueList.js';
import { QueuePage } from './screens/QueuePage.js';
import { useRoute } from './router.js';

function TopBar({ crumb }: { crumb: string | null }) {
  return (
    <header className="o-top">
      <Link href="/" className="o-brand">
        TrainyThing
      </Link>
      {crumb === null ? null : (
        <>
          <span className="o-crumb-sep" aria-hidden="true">
            /
          </span>
          <span className="o-crumb">{crumb}</span>
        </>
      )}
    </header>
  );
}

function Blocked() {
  return (
    <main className="o-main">
      <div className="o-card o-empty">
        <h1 className="title">Open this page on the machine running TrainyThing</h1>
        <p className="muted">
          The dashboard only answers on the computer the server is running on. That is on purpose:
          the share link exposes the review pages and nothing else, so a tunnel can never reach your
          queues, your settings or your results.
        </p>
        <p className="muted">
          On that machine, open <code>http://127.0.0.1:4747/</code> or run{' '}
          <code>trainything dashboard</code>.
        </p>
      </div>
    </main>
  );
}

export function App() {
  const route = useRoute();
  const [ready, setReady] = useState(false);
  const [blocked, setBlocked] = useState(isSessionLost);

  // One session at startup, before anything else asks for data. Later 401s are
  // retried inside the API client; only a refused session lands here.
  useEffect(() => {
    const off = onSessionLost(() => setBlocked(true));
    void startSession()
      .then(() => setBlocked(false))
      .catch(() => undefined)
      .finally(() => setReady(true));
    return off;
  }, []);

  const crumb = route.name === 'queue' ? route.slug : null;

  if (blocked) {
    return (
      <div className="o-app">
        <TopBar crumb={null} />
        <Blocked />
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="o-app">
        <TopBar crumb={crumb} />
        <main className="o-main">
          <p className="muted">Loading...</p>
        </main>
      </div>
    );
  }

  return (
    <div className="o-app">
      <TopBar crumb={crumb} />
      {route.name === 'list' ? (
        <QueueList />
      ) : route.name === 'queue' ? (
        <QueuePage slug={route.slug} tab={route.tab} />
      ) : (
        <main className="o-main">
          <div className="o-card o-empty">
            <h1 className="title">Nothing here</h1>
            <p className="muted">That address is not part of the dashboard.</p>
            <Link href="/" className="btn">
              Back to the queues
            </Link>
          </div>
        </main>
      )}
    </div>
  );
}
