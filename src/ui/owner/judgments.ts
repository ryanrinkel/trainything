/**
 * The Judgments tab's filter and sort (plan §12 D3).
 *
 * Viewing only: nothing here changes a judgment. Adjudication is a non-goal
 * (design §3) — the owner reads the disagreement and decides outside the tool.
 *
 * Both functions are pure over the results document so a 1,288-card queue can
 * be filtered, sorted and paged without another request.
 */
import type { ResultsCard } from '../../core/model.js';

/**
 * By the card's consensus, plus the cards nobody has judged yet. In choose and
 * select the value is an option id, which is why this is a string and not a
 * union: the list of what one can filter by is the queue's own vocabulary.
 */
export type VerdictFilter = 'all' | 'contested' | 'unjudged' | string;

export type SortKey = 'recent' | 'disagreement';

export interface JudgmentFilter {
  verdict: VerdictFilter;
  contestedOnly: boolean;
  /** reviewer id, or 'all' */
  reviewer: string;
  sort: SortKey;
}

export const DEFAULT_FILTER: JudgmentFilter = {
  verdict: 'all',
  contestedOnly: false,
  reviewer: 'all',
  sort: 'recent',
};

/** When this card was last judged, as epoch ms; 0 when it never was. */
export function lastJudgedAt(card: ResultsCard): number {
  let latest = 0;
  for (const judgment of card.judgments) {
    const at = Date.parse(judgment.at);
    if (!Number.isNaN(at) && at > latest) latest = at;
  }
  return latest;
}

function matchesVerdict(card: ResultsCard, verdict: VerdictFilter): boolean {
  switch (verdict) {
    case 'all':
      return true;
    case 'unjudged':
      return card.judgments.length === 0;
    case 'contested':
      return card.summary.contested;
    default: {
      const consensus = card.summary.consensus;
      // select and match: the card matches when the id is in the agreed set.
      if (Array.isArray(consensus)) {
        return consensus.some((entry) => (Array.isArray(entry) ? entry[1] === verdict : entry === verdict));
      }
      return consensus === verdict;
    }
  }
}

export function filterCards(cards: ResultsCard[], filter: JudgmentFilter): ResultsCard[] {
  return cards.filter((card) => {
    if (!matchesVerdict(card, filter.verdict)) return false;
    if (filter.contestedOnly && !card.summary.contested) return false;
    if (filter.reviewer !== 'all' && !card.judgments.some((j) => j.reviewer === filter.reviewer)) {
      return false;
    }
    return true;
  });
}

/**
 * `recent`: newest judgment first, never-judged cards last.
 * `disagreement`: contested first, then least agreement, then most judgments —
 * the order an owner hunting for the one card they disagree on wants.
 */
export function sortCards(cards: ResultsCard[], sort: SortKey): ResultsCard[] {
  const out = [...cards];
  if (sort === 'recent') {
    out.sort((a, b) => lastJudgedAt(b) - lastJudgedAt(a));
    return out;
  }
  out.sort((a, b) => {
    if (a.summary.contested !== b.summary.contested) return a.summary.contested ? -1 : 1;
    if (a.summary.agreement !== b.summary.agreement) return a.summary.agreement - b.summary.agreement;
    return b.judgments.length - a.judgments.length;
  });
  return out;
}

export function selectCards(cards: ResultsCard[], filter: JudgmentFilter): ResultsCard[] {
  return sortCards(filterCards(cards, filter), filter.sort);
}
