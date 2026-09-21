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
      counts: {},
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
      counts: {},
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
      counts: {},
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

// ---------------------------------------------------------------------------
// The three modes added by plan-modes §2.4. One rule, three readings, and the
// readings differ exactly where "majority" has to mean something new.
// ---------------------------------------------------------------------------

describe('summarizeCard — choose mode', () => {
  it('takes the plurality, not an absolute majority', () => {
    // 2 happy, 1 smug, 1 angry: happy wins with less than half the room.
    const s = summarizeCard('choose', j('happy', 'happy', 'smug', 'angry'));
    expect(s.counts).toEqual({ happy: 2, smug: 1, angry: 1 });
    expect(s.consensus).toBe('happy');
    expect(s.agreement).toBe(0.5);
    expect(s.contested).toBe(false);
  });

  it('a tie for first is contested, however many options there are', () => {
    const s = summarizeCard('choose', j('happy', 'angry', 'smug'));
    expect(s.consensus).toBe('contested');
    expect(s.contested).toBe(true);
    expect(s.agreement).toBe(0.333);
  });

  it('n = 1 is that verdict, at agreement 1', () => {
    expect(summarizeCard('choose', j('smug'))).toMatchObject({ consensus: 'smug', agreement: 1, n: 1 });
  });

  it('skips never vote, and all-skips is no consensus at all', () => {
    const s = summarizeCard('choose', j('happy', 'skip', 'skip'));
    expect(s).toMatchObject({ consensus: 'happy', n: 1, skip: 2, agreement: 1 });
    expect(summarizeCard('choose', j('skip', 'skip'))).toMatchObject({
      consensus: null,
      agreement: 0,
      contested: false,
      counts: {},
    });
  });
});

describe('summarizeCard — select mode', () => {
  it('counts each option separately and keeps the ids a majority ticked', () => {
    const s = summarizeCard('select', j(['joke', 'taunt'], ['taunt'], ['taunt', 'lie']));
    expect(s.counts).toEqual({ joke: 1, taunt: 3, lie: 1 });
    expect(s.consensus).toEqual(['taunt']);
    expect(s.contested).toBe(false);
  });

  it('an option at exactly half the room is contested, like a 2-2 split', () => {
    const s = summarizeCard('select', j(['taunt'], []));
    expect(s.consensus).toEqual([]);
    expect(s.contested).toBe(true);
  });

  it('"none of these" is a real answer, agreed on', () => {
    const s = summarizeCard('select', j([], []));
    expect(s.n).toBe(2);
    expect(s.consensus).toEqual([]);
    expect(s.agreement).toBe(1);
    expect(s.contested).toBe(false);
  });

  it('a duplicate id inside one verdict is still one reviewer', () => {
    expect(summarizeCard('select', j(['joke', 'joke'])).counts).toEqual({ joke: 1 });
  });

  it('agreement averages how lopsided each option was', () => {
    // joke: 2/2 unanimous. lie: 1/2 split. Mean of 1 and 0.5.
    expect(summarizeCard('select', j(['joke', 'lie'], ['joke'])).agreement).toBe(0.75);
  });
});

describe('summarizeCard — match mode', () => {
  const pairs = (...entries: Array<[string, string]>): Verdict => entries;

  it('keeps the pairs a majority drew and counts every one', () => {
    const s = summarizeCard('match', [
      { verdict: pairs(['l1', 'r1'], ['l2', 'r2']) },
      { verdict: pairs(['l1', 'r1'], ['l2', 'r2']) },
      { verdict: pairs(['l1', 'r1'], ['l2', 'r3']) },
    ]);
    expect(s.counts).toEqual({ 'l1>r1': 3, 'l2>r2': 2, 'l2>r3': 1 });
    expect(s.consensus).toEqual([
      ['l1', 'r1'],
      ['l2', 'r2'],
    ]);
    expect(s.contested).toBe(false);
  });

  it('one right item may serve several left items', () => {
    const s = summarizeCard('match', [{ verdict: pairs(['l1', 'r1'], ['l2', 'r1'], ['l3', 'r1']) }]);
    expect(s.consensus).toEqual([
      ['l1', 'r1'],
      ['l2', 'r1'],
      ['l3', 'r1'],
    ]);
    expect(s.agreement).toBe(1);
  });

  it('two rights tied for first on one left item is contested', () => {
    const s = summarizeCard('match', [
      { verdict: pairs(['l1', 'r1']) },
      { verdict: pairs(['l1', 'r2']) },
      { verdict: pairs(['l1', 'r3']) },
    ]);
    expect(s.consensus).toEqual([]);
    expect(s.contested).toBe(true);
  });

  it('leaving an item unplaced is an answer: half the room placing it is a split', () => {
    const s = summarizeCard('match', [{ verdict: pairs(['l1', 'r1']) }, { verdict: [] }]);
    expect(s.counts).toEqual({ 'l1>r1': 1 });
    expect(s.consensus).toEqual([]);
    expect(s.contested).toBe(true);
    expect(s.agreement).toBe(0.5);
  });

  it('nothing placed by anyone is agreement, not disagreement', () => {
    expect(summarizeCard('match', [{ verdict: [] }, { verdict: [] }])).toMatchObject({
      n: 2,
      consensus: [],
      agreement: 1,
      contested: false,
    });
  });

  it('n = 0 is no consensus, as in every mode', () => {
    expect(summarizeCard('match', j('skip'))).toMatchObject({ consensus: null, agreement: 0, n: 0 });
  });
});

describe('contestedCount — the new modes', () => {
  it('counts a choose tie and a select half-split', () => {
    expect(
      contestedCount('choose', ['c1', 'c2'], [
        { card_id: 'c1', verdict: 'happy' },
        { card_id: 'c1', verdict: 'angry' },
        { card_id: 'c2', verdict: 'happy' },
      ]),
    ).toBe(1);
    expect(
      contestedCount('select', ['c1'], [
        { card_id: 'c1', verdict: ['joke'] },
        { card_id: 'c1', verdict: [] },
      ]),
    ).toBe(1);
  });
});
