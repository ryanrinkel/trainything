import { describe, expect, it } from 'vitest';
import { contestedCount, summarizeCard } from '../../src/core/consensus.js';
import type { Verdict } from '../../src/core/model.js';

const j = (...verdicts: Verdict[]) => verdicts.map((verdict) => ({ verdict }));

describe('summarizeCard — single mode', () => {
  it('takes the majority of non-skip verdicts', () => {
    expect(summarizeCard('single', j('accept', 'accept', 'reject'))).toEqual({
      accept: 2,
      reject: 1,
      skip: 0,
      a: 0,
      b: 0,
      n: 3,
      consensus: 'accept',
      agreement: 0.667,
      contested: false,
    });
  });

  it('reports a reject majority', () => {
    const s = summarizeCard('single', j('reject', 'reject', 'reject'));
    expect(s.consensus).toBe('reject');
    expect(s.agreement).toBe(1);
    expect(s.n).toBe(3);
  });

  it('marks a tie contested with agreement 0.5', () => {
    expect(summarizeCard('single', j('accept', 'reject'))).toMatchObject({
      consensus: 'contested',
      contested: true,
      agreement: 0.5,
      n: 2,
    });
  });

  it('trusts a single judgment (n = 1 → agreement 1)', () => {
    expect(summarizeCard('single', j('reject'))).toMatchObject({
      consensus: 'reject',
      agreement: 1,
      n: 1,
      contested: false,
    });
  });

  it('skips do not vote but are counted', () => {
    expect(summarizeCard('single', j('accept', 'skip', 'skip'))).toMatchObject({
      accept: 1,
      skip: 2,
      n: 1,
      consensus: 'accept',
      agreement: 1,
    });
  });

  it('all skips means no consensus at all', () => {
    expect(summarizeCard('single', j('skip', 'skip'))).toEqual({
      accept: 0,
      reject: 0,
      skip: 2,
      a: 0,
      b: 0,
      n: 0,
      consensus: null,
      agreement: 0,
      contested: false,
    });
  });

  it('no judgments means no consensus', () => {
    expect(summarizeCard('single', [])).toMatchObject({ n: 0, consensus: null, agreement: 0, contested: false });
  });

  it('rounds agreement to 3 dp', () => {
    // 2 of 3 = 0.6666…
    expect(summarizeCard('single', j('accept', 'accept', 'reject')).agreement).toBe(0.667);
    // 5 of 7 = 0.71428…
    expect(
      summarizeCard('single', j('accept', 'accept', 'accept', 'accept', 'accept', 'reject', 'reject')).agreement,
    ).toBe(0.714);
  });
});

describe('summarizeCard — pair mode', () => {
  it('takes the majority of a vs b', () => {
    expect(summarizeCard('pair', j('a', 'a', 'b'))).toEqual({
      accept: 0,
      reject: 0,
      skip: 0,
      a: 2,
      b: 1,
      n: 3,
      consensus: 'a',
      agreement: 0.667,
      contested: false,
    });
  });

  it('marks a tie contested', () => {
    expect(summarizeCard('pair', j('a', 'b'))).toMatchObject({ consensus: 'contested', contested: true, agreement: 0.5 });
  });

  it('n = 1 with a skip alongside', () => {
    expect(summarizeCard('pair', j('b', 'skip'))).toMatchObject({ consensus: 'b', agreement: 1, n: 1, skip: 1 });
  });
});

describe('contestedCount', () => {
  const judgments = [
    { card_id: 'c1', verdict: 'accept' as Verdict },
    { card_id: 'c1', verdict: 'reject' as Verdict },
    { card_id: 'c2', verdict: 'accept' as Verdict },
    { card_id: 'c2', verdict: 'accept' as Verdict },
    { card_id: 'c3', verdict: 'skip' as Verdict },
    { card_id: 'c4', verdict: 'reject' as Verdict },
    { card_id: 'c4', verdict: 'accept' as Verdict },
  ];

  it('counts cards whose verdicts tie', () => {
    expect(contestedCount('single', ['c1', 'c2', 'c3', 'c4', 'c5'], judgments)).toBe(2);
  });

  it('ignores judgments for cards outside the list', () => {
    expect(contestedCount('single', ['c2', 'c3'], judgments)).toBe(0);
  });

  it('works in pair mode', () => {
    expect(
      contestedCount('pair', ['p1', 'p2'], [
        { card_id: 'p1', verdict: 'a' },
        { card_id: 'p1', verdict: 'b' },
        { card_id: 'p2', verdict: 'a' },
      ]),
    ).toBe(1);
  });

  it('is 0 with no judgments', () => {
    expect(contestedCount('single', ['c1', 'c2'], [])).toBe(0);
  });
});
