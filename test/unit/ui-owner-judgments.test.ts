/**
 * The Judgments tab's filter and sort (plan §12 D3). The gate for D3 is "find
 * the one card two reviewers disagreed on", which is exactly what the
 * disagreement sort and the contested filter are for, so both are pinned here
 * along with the reviewer filter and the default newest-first order.
 */
import { describe, expect, it } from 'vitest';
import type { Mode, ResultsCard, Verdict } from '../../src/core/model.js';
import { summarizeCard } from '../../src/core/consensus.js';
import {
  DEFAULT_FILTER,
  filterCards,
  lastJudgedAt,
  selectCards,
  sortCards,
  type JudgmentFilter,
} from '../../src/ui/owner/judgments.js';

function card(
  ref: string,
  judgments: Array<[Verdict, string, string]>,
  mode: Mode = 'single',
): ResultsCard {
  const rows = judgments.map(([verdict, reviewer, at]) => ({
    reviewer,
    verdict,
    note: null,
    ms: 1000,
    at,
  }));
  return {
    id: `c_${ref}`,
    ref,
    prompt: null,
    label: null,
    options: null,
    meta: {},
    items: [],
    judgments: rows,
    summary: summarizeCard(mode, rows),
  };
}

const accepted = card('accepted', [
  ['accept', 'r1', '2026-09-20T10:00:00.000Z'],
  ['accept', 'r2', '2026-09-20T10:05:00.000Z'],
]);
const rejected = card('rejected', [['reject', 'r1', '2026-09-20T11:00:00.000Z']]);
const contested = card('contested', [
  ['accept', 'r1', '2026-09-20T09:00:00.000Z'],
  ['reject', 'r2', '2026-09-20T09:01:00.000Z'],
]);
const untouched = card('untouched', []);
const all = [accepted, rejected, contested, untouched];

function filter(overrides: Partial<JudgmentFilter>): JudgmentFilter {
  return { ...DEFAULT_FILTER, ...overrides };
}

describe('filterCards', () => {
  it('filters by the card consensus, not by a single verdict', () => {
    expect(filterCards(all, filter({ verdict: 'accept' })).map((c) => c.ref)).toEqual(['accepted']);
    expect(filterCards(all, filter({ verdict: 'reject' })).map((c) => c.ref)).toEqual(['rejected']);
  });

  it('finds the contested cards, and the ones nobody has touched', () => {
    expect(filterCards(all, filter({ verdict: 'contested' })).map((c) => c.ref)).toEqual([
      'contested',
    ]);
    expect(filterCards(all, filter({ verdict: 'unjudged' })).map((c) => c.ref)).toEqual([
      'untouched',
    ]);
  });

  it('keeps only the cards a chosen reviewer judged', () => {
    expect(filterCards(all, filter({ reviewer: 'r2' })).map((c) => c.ref)).toEqual([
      'accepted',
      'contested',
    ]);
  });

  it('stacks the contested toggle on top of the verdict', () => {
    expect(filterCards(all, filter({ contestedOnly: true })).map((c) => c.ref)).toEqual([
      'contested',
    ]);
    expect(filterCards(all, filter({ verdict: 'accept', contestedOnly: true }))).toEqual([]);
  });

  it('shows everything by default', () => {
    expect(filterCards(all, DEFAULT_FILTER)).toHaveLength(4);
  });
});

describe('sortCards', () => {
  it('puts the most recently judged card first and never-judged cards last', () => {
    expect(sortCards(all, 'recent').map((c) => c.ref)).toEqual([
      'rejected',
      'accepted',
      'contested',
      'untouched',
    ]);
  });

  it('puts disagreement first', () => {
    expect(sortCards(all, 'disagreement')[0]?.ref).toBe('contested');
  });

  it('breaks a tie in agreement by the number of judgments', () => {
    const thin = card('thin', [['accept', 'r1', '2026-09-20T10:00:00.000Z']]);
    const thick = card('thick', [
      ['accept', 'r1', '2026-09-20T10:00:00.000Z'],
      ['accept', 'r2', '2026-09-20T10:01:00.000Z'],
      ['accept', 'r3', '2026-09-20T10:02:00.000Z'],
    ]);
    expect(sortCards([thin, thick], 'disagreement').map((c) => c.ref)).toEqual(['thick', 'thin']);
  });

  it('does not mutate the array it was given', () => {
    const input = [...all];
    sortCards(input, 'recent');
    expect(input.map((c) => c.ref)).toEqual(all.map((c) => c.ref));
  });
});

describe('selectCards', () => {
  it('filters, then sorts', () => {
    const chosen = selectCards(all, filter({ reviewer: 'r1', sort: 'recent' }));
    expect(chosen.map((c) => c.ref)).toEqual(['rejected', 'accepted', 'contested']);
  });
});

describe('lastJudgedAt', () => {
  it('is the newest judgment, and zero when there is none', () => {
    expect(lastJudgedAt(accepted)).toBe(Date.parse('2026-09-20T10:05:00.000Z'));
    expect(lastJudgedAt(untouched)).toBe(0);
  });
});
