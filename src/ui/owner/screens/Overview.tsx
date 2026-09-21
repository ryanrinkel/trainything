/**
 * Overview (plan §12 D1): the answers to "where is the link", "how far along
 * is it", "who is reviewing", "what did they say" and "how do I get the data
 * out", in that order, because that is the order the questions arrive in.
 *
 * The notes are grouped exactly as `summary.md` groups them (notes.ts), and
 * the contested cards are shown with their media through the reviewer's own
 * viewers (results.ts -> `src/ui/media`), so the owner sees what the reviewer
 * saw.
 */
import { useState } from 'react';
import type { DoneReason, Queue, ResultsDocument } from '../../../core/model.js';
import { Media } from '../../media/Media.js';
import { bundleUrl, describeError, downloadUrl, startShare } from '../api.js';
import { Bar } from '../components/Bar.js';
import { CopyButton } from '../components/Copy.js';
import { Qr } from '../components/Qr.js';
import { dateTime, duration, groupDigits, percent, relativeTime } from '../format.js';
import { cardNotes, contestedCards, groupNotes, splitLabel, type NoteSection } from '../notes.js';
import { optionLabels, toReviewerCard } from '../results.js';
import type { QueueState } from '../useQueue.js';
import { AddCards } from './AddCards.js';

const DONE_REASONS: Record<DoneReason, string> = {
  seen_all: 'every reviewer has seen every card',
  min_reviews: 'every card has the reviews it needed',
  deadline: 'the deadline passed',
  closed: 'you closed it',
};

/** The completion rule as a sentence (design §8.8, "Completion semantics"). */
export function completionWords(queue: Queue): string {
  const min = queue.completion.min_reviews_per_card;
  const deadline = queue.completion.deadline;
  const parts: string[] = [];
  if (min !== undefined) {
    parts.push(`done when every card has ${min} ${min === 1 ? 'review' : 'reviews'}`);
  }
  if (deadline !== undefined) parts.push(`done at ${dateTime(deadline)}`);
  if (parts.length === 0) return 'Done when you close it.';
  return `${parts.join(', or ')}, or when you close it.`;
}

function Notes({ section, names }: { section: NoteSection; names: Map<string, string> }) {
  if (section.notes.length === 0) return null;
  return (
    <section className="o-notes">
      <h3 className="o-sub">{`${section.title} (${section.notes.length})`}</h3>
      <ul className="o-note-list">
        {section.notes.map((note, index) => (
          <li key={`${note.ref}-${index}`}>
            <span className="o-note-text">{note.note}</span>{' '}
            <span className="o-note-ref">
              ({note.ref}
              {names.get(note.reviewer) === undefined ? '' : `, ${names.get(note.reviewer)}`})
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Links({
  handle,
  localUrl,
  shareUrl,
  onShared,
}: {
  handle: string;
  localUrl: string;
  shareUrl: string | null;
  onShared: (url: string, changed: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = (): void => {
    setBusy(true);
    setError(null);
    void startShare(handle)
      .then((response) => onShared(response.share_url, response.changed))
      .catch((err: unknown) => setError(describeError(err)))
      .finally(() => setBusy(false));
  };

  return (
    <section className="o-card">
      <h2 className="o-card-title">Links</h2>

      <div className="o-link-row">
        <span className="o-link-kind">On this machine</span>
        <a className="o-link" href={localUrl} target="_blank" rel="noreferrer">
          {localUrl}
        </a>
        <CopyButton value={localUrl} />
      </div>

      {shareUrl === null ? (
        <div className="o-link-row o-link-row-start">
          <p className="muted">
            No share link yet. Starting the tunnel makes a public address anyone can review at; the
            dashboard stays on this machine.
          </p>
          <button type="button" className="btn btn-primary" onClick={start} disabled={busy}>
            {busy ? 'Starting the tunnel...' : 'Start tunnel'}
          </button>
          <p className="o-hint" aria-live="polite">
            {busy ? 'The first one can take 10 to 20 seconds.' : ''}
          </p>
          {error === null ? null : <p className="o-error">{error}</p>}
        </div>
      ) : (
        <>
          <div className="o-link-row">
            <span className="o-link-kind">Share link</span>
            <a className="o-link" href={shareUrl} target="_blank" rel="noreferrer">
              {shareUrl}
            </a>
            <CopyButton value={shareUrl} />
          </div>
          <Qr value={shareUrl} />
        </>
      )}
    </section>
  );
}

function Reviewers({ doc }: { doc: ResultsDocument }) {
  if (doc.reviewers.length === 0) {
    return (
      <section className="o-card">
        <h2 className="o-card-title">Reviewers</h2>
        <p className="muted">Nobody has opened the link yet.</p>
      </section>
    );
  }
  return (
    <section className="o-card">
      <h2 className="o-card-title">Reviewers</h2>
      <div className="o-table" role="table" aria-label="Reviewers">
        <div className="o-tr o-th" role="row">
          <span role="columnheader">Name</span>
          <span role="columnheader">Email</span>
          <span role="columnheader">Judged</span>
          <span role="columnheader">First seen</span>
          <span role="columnheader">Last seen</span>
        </div>
        {doc.reviewers.map((reviewer) => (
          <div className="o-tr" role="row" key={reviewer.id}>
            <span role="cell" data-label="Name">
              {reviewer.name ?? 'anonymous'}
            </span>
            <span role="cell" data-label="Email" className="muted">
              {reviewer.email ?? '—'}
            </span>
            <span role="cell" data-label="Judged" className="o-cell-progress">
              <span className="o-num">
                {groupDigits(reviewer.judged)} / {groupDigits(doc.summary.cards)}
              </span>
              <Bar
                part={reviewer.judged}
                whole={doc.summary.cards}
                label={`${reviewer.name ?? 'anonymous'} progress`}
              />
            </span>
            <span role="cell" data-label="First seen" className="muted">
              {dateTime(reviewer.first_at)}
            </span>
            <span role="cell" data-label="Last seen" className="muted">
              {dateTime(reviewer.last_at)}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

export function Overview({ handle, state }: { handle: string; state: QueueState }) {
  const { detail, status, results, refresh, setDetail } = state;
  const [shareNotice, setShareNotice] = useState<string | null>(null);

  if (detail === null) return null;
  const queue = detail.queue;
  const pair = queue.mode === 'pair';
  const slug = queue.share_token ?? queue.id;

  const onShared = (url: string, changed: boolean): void => {
    setDetail({ ...detail, share_url: url });
    setShareNotice(
      changed
        ? 'The tunnel restarted, so any share link you handed out before this one no longer works. Send the new one.'
        : null,
    );
  };

  const names = new Map<string, string>();
  for (const reviewer of results?.reviewers ?? []) names.set(reviewer.id, reviewer.name ?? 'anonymous');

  const labels = results === null ? new Map<string, string>() : optionLabels(results);
  const groups =
    results === null
      ? null
      : groupNotes(results.cards, queue.mode, labels, (queue.options ?? []).map((o) => o.id));
  const contested = results === null ? [] : contestedCards(results);
  // choose and select answer a question; the distribution IS the answer, so it
  // goes where accept/reject would be rather than under the notes.
  const distribution =
    results === null || !(queue.mode === 'choose' || queue.mode === 'select')
      ? null
      : (queue.options ?? []).map((option) => ({
          option,
          cards: results.summary.counts[option.id] ?? 0,
        }));
  const voted = results === null ? 0 : results.cards.filter((card) => card.summary.n > 0).length;

  return (
    <div className="o-stack">
      {shareNotice === null ? null : <p className="notice">{shareNotice}</p>}

      <Links
        handle={handle}
        localUrl={detail.local_url}
        shareUrl={detail.share_url}
        onShared={onShared}
      />

      <section className="o-card">
        <h2 className="o-card-title">Progress</h2>
        {status === null ? (
          <p className="muted">Loading...</p>
        ) : (
          <>
            <div className="o-stats">
              <div className="o-stat">
                <span className="o-stat-num">{groupDigits(status.cards)}</span>
                <span className="o-stat-label">cards</span>
              </div>
              <div className="o-stat">
                <span className="o-stat-num">{groupDigits(status.judged)}</span>
                <span className="o-stat-label">judged</span>
              </div>
              <div className="o-stat">
                <span className="o-stat-num">{groupDigits(status.judgments)}</span>
                <span className="o-stat-label">judgments</span>
              </div>
              <div className="o-stat">
                <span className="o-stat-num">{groupDigits(status.reviewers)}</span>
                <span className="o-stat-label">reviewers</span>
              </div>
              <div className="o-stat">
                <span className="o-stat-num">{status.coverage.toFixed(2)}</span>
                <span className="o-stat-label">coverage</span>
              </div>
              <div className="o-stat">
                <span className={`o-stat-num${status.contested > 0 ? ' o-contested' : ''}`}>
                  {groupDigits(status.contested)}
                </span>
                <span className="o-stat-label">contested</span>
              </div>
            </div>
            <Bar part={status.judged} whole={status.cards} label="Cards judged" />
            <p className="muted">
              {percent(status.judged, status.cards)}% of cards have at least one judgment.
            </p>
            <p className="muted">{completionWords(queue)}</p>
            <p className="muted">
              {status.done
                ? `Done: ${status.reason === null ? 'the completion rule was met' : DONE_REASONS[status.reason]}.`
                : 'Not done yet.'}
            </p>
          </>
        )}
      </section>

      <AddCards handle={handle} state={state} />

      {results === null ? null : <Reviewers doc={results} />}

      {results === null || groups === null ? null : (
        <section className="o-card">
          <h2 className="o-card-title">Results</h2>
          <div className="o-stats">
            {queue.mode === 'single' || queue.mode === 'pair' ? (
              <>
                <div className="o-stat">
                  <span className="o-stat-num">
                    {groupDigits(pair ? results.summary.a : results.summary.accept)}
                  </span>
                  <span className="o-stat-label">{pair ? 'A' : 'accept'}</span>
                </div>
                <div className="o-stat">
                  <span className="o-stat-num">
                    {groupDigits(pair ? results.summary.b : results.summary.reject)}
                  </span>
                  <span className="o-stat-label">{pair ? 'B' : 'reject'}</span>
                </div>
              </>
            ) : (
              <div className="o-stat">
                <span className="o-stat-num">{groupDigits(results.summary.judged)}</span>
                <span className="o-stat-label">judged</span>
              </div>
            )}
            <div className="o-stat">
              <span className="o-stat-num">{groupDigits(results.summary.skip)}</span>
              <span className="o-stat-label">skip</span>
            </div>
            <div className="o-stat">
              <span className={`o-stat-num${results.summary.contested > 0 ? ' o-contested' : ''}`}>
                {groupDigits(results.summary.contested)}
              </span>
              <span className="o-stat-label">contested</span>
            </div>
            <div className="o-stat">
              <span className="o-stat-num">{groupDigits(results.summary.notes)}</span>
              <span className="o-stat-label">notes</span>
            </div>
          </div>

          {distribution === null ? null : (
            <table className="o-dist">
              <caption>{`Answers · ${groupDigits(voted)} ${voted === 1 ? 'card' : 'cards'} with a verdict`}</caption>
              <thead>
                <tr>
                  <th scope="col">Answer</th>
                  <th scope="col">id</th>
                  <th scope="col">Cards</th>
                  <th scope="col">Share</th>
                </tr>
              </thead>
              <tbody>
                {distribution.map((row) => (
                  <tr key={row.option.id}>
                    <th scope="row">{row.option.label}</th>
                    <td className="o-ref">{row.option.id}</td>
                    <td>{groupDigits(row.cards)}</td>
                    <td>
                      <Bar part={row.cards} whole={voted} label={`${row.option.label} share`} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {groups.total === 0 && contested.length === 0 ? (
            <p className="muted">No notes and no disagreement yet.</p>
          ) : null}

          <Notes section={groups.negative} names={names} />

          {contested.length === 0 ? null : (
            <section className="o-notes">
              <h3 className="o-sub">{`Contested cards (${contested.length})`}</h3>
              <ul className="o-contested-list">
                {contested.map((card) => (
                  <li className="o-contested-card" key={card.id}>
                    <div className="o-contested-media">
                      <Media card={toReviewerCard(card, slug)} mode={queue.mode} />
                    </div>
                    <div className="o-contested-body">
                      <h4 className="o-contested-title">{card.label ?? card.ref}</h4>
                      {(card.prompt ?? queue.prompt) === null ? null : (
                        <p className="muted">{card.prompt ?? queue.prompt}</p>
                      )}
                      <p className="o-split">{splitLabel(card, queue.mode, labels)}</p>
                      <ul className="o-note-list">
                        {cardNotes(card).map((note, index) => (
                          <li key={index}>
                            <span className="o-note-who">
                              {names.get(note.reviewer) ?? 'anonymous'}
                            </span>{' '}
                            <span className="o-note-text">{note.note}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <Notes section={groups.positive} names={names} />
          {groups.extra.map((section) => (
            <Notes section={section} names={names} key={section.key} />
          ))}
          <Notes section={groups.skip} names={names} />
        </section>
      )}

      <section className="o-card">
        <h2 className="o-card-title">Downloads</h2>
        <p className="muted">
          The same files <code>trainything results --out</code> writes.
        </p>
        <div className="o-downloads">
          <a className="btn" href={bundleUrl(handle)} download>
            results.zip
          </a>
          <a className="btn" href={downloadUrl(handle, 'labels')} download>
            labels.jsonl
          </a>
          {pair ? (
            <a className="btn" href={downloadUrl(handle, 'preferences')} download>
              preferences.jsonl
            </a>
          ) : null}
          <a className="btn" href={downloadUrl(handle, 'summary')} download>
            summary.md
          </a>
        </div>
      </section>

      {results === null || results.summary.judged === 0 ? null : (
        <p className="o-hint">
          {`Last judgment ${relativeTime(lastJudgment(results))} · median time per card ${medianTime(results)}`}
        </p>
      )}

      <button type="button" className="btn o-btn-small o-refresh" onClick={() => void refresh()}>
        Refresh now
      </button>
    </div>
  );
}

/** The most recent judgment across the queue, for the quiet footer line. */
function lastJudgment(doc: ResultsDocument | null): string | null {
  if (doc === null) return null;
  let latest: string | null = null;
  for (const card of doc.cards) {
    for (const judgment of card.judgments) {
      if (latest === null || judgment.at > latest) latest = judgment.at;
    }
  }
  return latest;
}

/** Median judgment time, which says more about the loop than the mean does. */
function medianTime(doc: ResultsDocument | null): string {
  if (doc === null) return '—';
  const times: number[] = [];
  for (const card of doc.cards) {
    for (const judgment of card.judgments) {
      if (judgment.ms !== null) times.push(judgment.ms);
    }
  }
  if (times.length === 0) return '—';
  times.sort((a, b) => a - b);
  const middle = Math.floor(times.length / 2);
  const value =
    times.length % 2 === 1 ? times[middle] : ((times[middle - 1] ?? 0) + (times[middle] ?? 0)) / 2;
  return duration(value ?? null);
}
