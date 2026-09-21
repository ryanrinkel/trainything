/**
 * Judgments (plan §12 D3): every card with every verdict, note, timing and
 * reviewer, filterable and sortable, and nothing else.
 *
 * Viewing only. Adjudication is a non-goal (design §3) — there is no way to
 * overrule a reviewer here, by design, and the page says so rather than
 * leaving the owner hunting for the button.
 *
 * A 1,288-card queue is the normal case, so the list is paged at 100 with a
 * Show more button: no virtualization library, and the filter and sort run
 * over the already-loaded results document.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Mode, Option, ResultsCard } from '../../../core/model.js';
import { Media } from '../../media/Media.js';
import { ConsensusPill, VerdictPill } from '../components/Pill.js';
import { dateTime, duration, groupDigits } from '../format.js';
import { DEFAULT_FILTER, selectCards, type JudgmentFilter, type SortKey, type VerdictFilter } from '../judgments.js';
import { countsLabel, optionLabels, toReviewerCard } from '../results.js';
import type { QueueState } from '../useQueue.js';

const PAGE = 100;

/**
 * What one can filter by. In choose and select that is the queue's own
 * vocabulary — filtering a 180-card emotion queue down to the angry ones is
 * the whole reason the tab exists — so the options come from the queue, not
 * from a constant. Match has no single-value consensus to filter by, so it
 * gets contested and unjudged and nothing else.
 */
function verdictOptions(mode: Mode, options: Option[]): Array<{ value: VerdictFilter; label: string }> {
  let verdicts: Array<{ value: VerdictFilter; label: string }>;
  if (mode === 'pair') {
    verdicts = [
      { value: 'a', label: 'A' },
      { value: 'b', label: 'B' },
    ];
  } else if (mode === 'choose' || mode === 'select') {
    verdicts = options.map((option) => ({ value: option.id, label: option.label }));
  } else if (mode === 'match') {
    verdicts = [];
  } else {
    verdicts = [
      { value: 'accept', label: 'Accept' },
      { value: 'reject', label: 'Reject' },
    ];
  }
  return [
    { value: 'all', label: 'Every card' },
    ...verdicts,
    { value: 'contested', label: 'Contested' },
    { value: 'unjudged', label: 'Not judged yet' },
  ];
}

function CardRow({
  card,
  mode,
  slug,
  names,
  defaultPrompt,
  labels,
}: {
  card: ResultsCard;
  mode: Mode;
  slug: string;
  names: Map<string, string>;
  defaultPrompt: string | null;
  labels: ReadonlyMap<string, string>;
}) {
  const prompt = card.prompt ?? defaultPrompt;
  const counts =
    mode === 'pair'
      ? `${card.summary.a} A / ${card.summary.b} B`
      : mode === 'single'
        ? `${card.summary.accept} accept / ${card.summary.reject} reject`
        : countsLabel(card.summary.counts, labels, mode === 'match');

  return (
    <li className="o-judge-card">
      <div className="o-judge-media">
        <Media card={toReviewerCard(card, slug)} mode={mode} />
      </div>
      <div className="o-judge-body">
        <div className="o-judge-head">
          <h3 className="o-judge-title">{card.label ?? card.ref}</h3>
          {/* Contested is its own badge; the consensus pill would only say it twice. */}
          {card.summary.contested ? (
            <span className="o-badge">contested</span>
          ) : (
            <ConsensusPill consensus={card.summary.consensus} labels={labels} />
          )}
        </div>
        {prompt === null ? null : <p className="muted">{prompt}</p>}
        <p className="o-judge-meta">
          {card.label === null ? null : <span className="o-ref">{card.ref}</span>}
          <span>{counts}</span>
          {card.summary.skip > 0 ? <span>{card.summary.skip} skip</span> : null}
        </p>

        {card.judgments.length === 0 ? (
          <p className="muted">Nobody has judged this card yet.</p>
        ) : (
          <ul className="o-judge-list">
            {card.judgments.map((judgment, index) => (
              <li className="o-judge-row" key={`${judgment.reviewer}-${index}`}>
                <span className="o-judge-who">{names.get(judgment.reviewer) ?? 'anonymous'}</span>
                <VerdictPill verdict={judgment.verdict} labels={labels} />
                <span className="o-judge-note">{judgment.note ?? ''}</span>
                <span className="o-judge-time">{duration(judgment.ms)}</span>
                <span className="o-judge-when">{dateTime(judgment.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

export function Judgments({ state }: { state: QueueState }) {
  const { detail, results } = state;
  const [filter, setFilter] = useState<JudgmentFilter>(DEFAULT_FILTER);
  const [shown, setShown] = useState(PAGE);

  const cards = useMemo(
    () => (results === null ? [] : selectCards(results.cards, filter)),
    [results, filter],
  );

  // A new filter starts at the top of its own list.
  useEffect(() => setShown(PAGE), [filter]);

  if (detail === null || results === null) return <p className="muted">Loading...</p>;

  const queue = detail.queue;
  const slug = queue.share_token ?? queue.id;
  const labels = optionLabels(results);
  const names = new Map<string, string>();
  for (const reviewer of results.reviewers) names.set(reviewer.id, reviewer.name ?? 'anonymous');

  const set = <K extends keyof JudgmentFilter>(key: K, value: JudgmentFilter[K]): void => {
    setFilter({ ...filter, [key]: value });
  };

  return (
    <div className="o-stack">
      <p className="o-hint">
        Reading only. TrainyThing never overrules a reviewer: decide outside it, or make a new queue
        from the contested cards.
      </p>

      <div className="o-filters">
        <label className="o-inline-field">
          <span>Verdict</span>
          <select
            value={filter.verdict}
            onChange={(event) => set('verdict', event.target.value as VerdictFilter)}
          >
            {verdictOptions(queue.mode, queue.options ?? []).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>

        <label className="o-inline-field">
          <span>Reviewer</span>
          <select value={filter.reviewer} onChange={(event) => set('reviewer', event.target.value)}>
            <option value="all">Anyone</option>
            {results.reviewers.map((reviewer) => (
              <option key={reviewer.id} value={reviewer.id}>
                {reviewer.name ?? 'anonymous'}
              </option>
            ))}
          </select>
        </label>

        <label className="o-inline-field">
          <span>Sort</span>
          <select value={filter.sort} onChange={(event) => set('sort', event.target.value as SortKey)}>
            <option value="recent">Most recently judged</option>
            <option value="disagreement">Most disagreement</option>
          </select>
        </label>

        <label className="o-check">
          <input
            type="checkbox"
            checked={filter.contestedOnly}
            onChange={(event) => set('contestedOnly', event.target.checked)}
          />
          <span>Contested only</span>
        </label>
      </div>

      <p className="o-status" aria-live="polite">
        {`${groupDigits(cards.length)} of ${groupDigits(results.cards.length)} cards`}
      </p>

      {cards.length === 0 ? (
        <div className="o-card o-empty">
          <p className="muted">No card matches that filter.</p>
        </div>
      ) : (
        <>
          <ul className="o-judge-cards">
            {cards.slice(0, shown).map((card) => (
              <CardRow
                key={card.id}
                card={card}
                mode={queue.mode}
                slug={slug}
                names={names}
                defaultPrompt={queue.prompt}
                labels={labels}
              />
            ))}
          </ul>
          {shown < cards.length ? (
            <button type="button" className="btn" onClick={() => setShown(shown + PAGE)}>
              {`Show more (${groupDigits(cards.length - shown)} left)`}
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
