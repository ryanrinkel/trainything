/**
 * The queue list (plan §12 D1): every queue the owner has, newest first, with
 * enough on each row to answer "is anything happening?" without opening it.
 *
 * The rows come from `GET /api/queues` unfiltered and the project filter is
 * applied here, so the filter's own options stay complete whatever is selected
 * (the route takes a `project=` too, but filtering server-side would hide
 * every other project from the list of projects). The choice is remembered,
 * because an owner working on one project wants that project tomorrow as well.
 *
 * Refreshes every 5 seconds while the tab is in front. A list nobody is
 * looking at is not worth a request.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { QueueListEntry } from '../../../core/model.js';
import { describeError, listQueues } from '../api.js';
import { Bar } from '../components/Bar.js';
import { Link } from '../components/Link.js';
import { StatusPill } from '../components/Pill.js';
import { groupDigits, relativeTime } from '../format.js';
import { queuePath, useVisible } from '../router.js';

const REFRESH_MS = 5000;
const FILTER_KEY = 'trainything.owner.project';
/** The empty string is "every project": a project tag is never empty. */
const ALL = '';

function readStoredProject(): string {
  try {
    return window.localStorage.getItem(FILTER_KEY) ?? ALL;
  } catch {
    return ALL;
  }
}

function storeProject(value: string): void {
  try {
    window.localStorage.setItem(FILTER_KEY, value);
  } catch {
    // A browser with storage switched off still filters; it just forgets.
  }
}

export function QueueList() {
  const [entries, setEntries] = useState<QueueListEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [project, setProject] = useState<string>(readStoredProject);
  const [now, setNow] = useState(() => Date.now());
  const visible = useVisible();

  const load = useCallback(async (): Promise<void> => {
    try {
      const next = await listQueues();
      setEntries(next);
      setError(null);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setNow(Date.now());
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load, visible]);

  const projects = useMemo(() => {
    const seen = new Set<string>();
    for (const entry of entries ?? []) seen.add(entry.project);
    return [...seen].sort((a, b) => a.localeCompare(b));
  }, [entries]);

  const shown = useMemo(
    () => (entries ?? []).filter((entry) => project === ALL || entry.project === project),
    [entries, project],
  );

  const onProject = (value: string): void => {
    setProject(value);
    storeProject(value);
  };

  return (
    <main className="o-main">
      <div className="o-head">
        <h1 className="title">Queues</h1>
        {projects.length > 1 ? (
          <label className="o-inline-field">
            <span>Project</span>
            <select value={project} onChange={(event) => onProject(event.target.value)}>
              <option value={ALL}>All projects</option>
              {projects.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>

      {error === null ? null : <p className="o-error">{error}</p>}

      {entries === null ? (
        <p className="muted">Loading...</p>
      ) : shown.length === 0 ? (
        <div className="o-card o-empty">
          <h2 className="o-card-title">
            {entries.length === 0 ? 'No queues yet' : 'Nothing in this project'}
          </h2>
          <p className="muted">
            Make one with <code>trainything create</code> in the folder your files are in, or ask
            your agent to create a queue for you. It shows up here as soon as it exists.
          </p>
        </div>
      ) : (
        <ul className="o-rows">
          {shown.map((entry) => {
            const handle = entry.slug ?? entry.queue_id;
            return (
              <li className="o-row" key={entry.queue_id}>
                <div className="o-row-main">
                  <Link href={queuePath(handle)} className="o-row-slug">
                    {entry.slug ?? 'open'}
                  </Link>
                  <span className="o-row-title">{entry.title}</span>
                  <StatusPill status={entry.status} done={entry.progress.done} />
                </div>
                <div className="o-row-stats">
                  <div className="o-row-progress">
                    <span className="o-num">
                      {groupDigits(entry.progress.judged)} / {groupDigits(entry.progress.cards)}
                    </span>
                    <Bar
                      part={entry.progress.judged}
                      whole={entry.progress.cards}
                      label={`${entry.title} progress`}
                    />
                  </div>
                  <span className="o-row-stat">
                    {groupDigits(entry.progress.reviewers)}{' '}
                    {entry.progress.reviewers === 1 ? 'reviewer' : 'reviewers'}
                  </span>
                  {entry.progress.contested > 0 ? (
                    <span className="o-row-stat o-contested">
                      {groupDigits(entry.progress.contested)} contested
                    </span>
                  ) : null}
                  <span className="o-row-stat o-row-when">
                    {relativeTime(entry.last_activity_at, now)}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
