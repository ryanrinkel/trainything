import { describe, expect, it } from 'vitest';
import { limitCards, sortCards } from '../../src/core/ingest/order.js';
import type { CardInput, SortSpec } from '../../src/core/model.js';

const asc = (by: string): SortSpec => ({ by, order: 'asc' });
const desc = (by: string): SortSpec => ({ by, order: 'desc' });

function cards(...refs: string[]): CardInput[] {
  return refs.map((ref) => ({ ref, text: ref }));
}

const refs = (list: CardInput[]): (string | undefined)[] => list.map((c) => c.ref);

describe('sortCards', () => {
  const scored: CardInput[] = [
    { ref: 'a', text: 'a', meta: { confidence: 0.42, flagged: false } },
    { ref: 'b', text: 'b', meta: { confidence: 0.91, flagged: true } },
    { ref: 'c', text: 'c', meta: { confidence: 0.15, flagged: false } },
    { ref: 'd', text: 'd', meta: { confidence: 0.77, flagged: true } },
  ];

  it('leaves the cards alone when there is no spec', () => {
    expect(refs(sortCards(scored, undefined))).toEqual(['a', 'b', 'c', 'd']);
    expect(refs(sortCards(scored, []))).toEqual(['a', 'b', 'c', 'd']);
    // and never mutates the input
    const copy = sortCards(scored, [desc('meta.confidence')]);
    expect(copy).not.toBe(scored);
    expect(refs(scored)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('compares numbers numerically, not as strings', () => {
    const ns: CardInput[] = [{ ref: '9', meta: { n: 9 } }, { ref: '10', meta: { n: 10 } }, { ref: '1', meta: { n: 1 } }];
    expect(refs(sortCards(ns, [asc('meta.n')]))).toEqual(['1', '9', '10']);
    expect(refs(sortCards(ns, [desc('meta.n')]))).toEqual(['10', '9', '1']);
  });

  it('sorts booleans false before true', () => {
    expect(refs(sortCards(scored, [asc('meta.flagged')]))).toEqual(['a', 'c', 'b', 'd']);
    expect(refs(sortCards(scored, [desc('meta.flagged')]))).toEqual(['b', 'd', 'a', 'c']);
  });

  it('sorts strings with localeCompare, and reaches into items', () => {
    expect(refs(sortCards(cards('pear', 'Apple', 'banana'), [asc('ref')]))).toEqual(['Apple', 'banana', 'pear']);
    const paired: CardInput[] = [
      { ref: 'p2', items: [{ ref: 'zeta', text: 'z' }] },
      { ref: 'p1', items: [{ ref: 'alpha', text: 'a' }] },
    ];
    expect(refs(sortCards(paired, [asc('items[0].ref')]))).toEqual(['p1', 'p2']);
  });

  it('puts missing values last whichever way the sort runs', () => {
    const patchy: CardInput[] = [
      { ref: 'a', meta: {} },
      { ref: 'b', meta: { score: 2 } },
      { ref: 'c', meta: { score: null } },
      { ref: 'd', meta: { score: 1 } },
    ];
    expect(refs(sortCards(patchy, [asc('meta.score')]))).toEqual(['d', 'b', 'a', 'c']);
    expect(refs(sortCards(patchy, [desc('meta.score')]))).toEqual(['b', 'd', 'a', 'c']);
  });

  it('applies specs in priority order', () => {
    expect(refs(sortCards(scored, [desc('meta.flagged'), asc('meta.confidence')]))).toEqual(['d', 'b', 'c', 'a']);
    expect(refs(sortCards(scored, [asc('meta.confidence'), desc('meta.flagged')]))).toEqual(['c', 'a', 'd', 'b']);
  });

  it('is stable: equal keys keep their input order', () => {
    const tied: CardInput[] = ['a', 'b', 'c', 'd', 'e'].map((ref) => ({ ref, meta: { group: 1 } }));
    expect(refs(sortCards(tied, [asc('meta.group')]))).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(refs(sortCards(tied, [desc('meta.group')]))).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});

describe('limitCards', () => {
  const six = cards('a', 'b', 'c', 'd', 'e', 'f');

  it('keeps everything when neither limit nor sample is given', () => {
    const out = limitCards(six, {});
    expect(refs(out.cards)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(out.dropped).toBe(0);
  });

  it('limit takes the head and counts the rest', () => {
    expect(limitCards(six, { limit: 3 })).toEqual({ cards: six.slice(0, 3), dropped: 3 });
    expect(limitCards(six, { limit: 6 }).dropped).toBe(0);
    expect(limitCards(six, { limit: 99 }).dropped).toBe(0);
  });

  it('samples with the injected rng, keeping the original relative order', () => {
    // A rng pinned at 0 makes Fisher-Yates deterministic: the picked indexes
    // are 1, 2, 3 — and they come back in that order, not the drawn order.
    const out = limitCards(six, { sample: 3, random: () => 0 });
    expect(refs(out.cards)).toEqual(['b', 'c', 'd']);
    expect(out.dropped).toBe(3);

    // any seeded generator gives the same answer twice, and never reorders
    const seeded = (): (() => number) => {
      let s = 0x2f6e2b1;
      return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 0x100000000;
      };
    };
    const first = refs(limitCards(six, { sample: 4, random: seeded() }).cards);
    const second = refs(limitCards(six, { sample: 4, random: seeded() }).cards);
    expect(first).toEqual(second);
    expect(first).toHaveLength(4);
    expect(new Set(first).size).toBe(4);
    expect([...first].sort()).toEqual(first);
  });

  it('keeps everything when the sample is not smaller than the deck', () => {
    expect(limitCards(six, { sample: 6, random: () => 0 }).dropped).toBe(0);
    expect(refs(limitCards(six, { sample: 9, random: () => 0 }).cards)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(limitCards([], { sample: 2 })).toEqual({ cards: [], dropped: 0 });
  });

  it('sample wins when both are given', () => {
    const out = limitCards(six, { limit: 5, sample: 2, random: () => 0 });
    expect(refs(out.cards)).toEqual(['b', 'c']);
    expect(out.dropped).toBe(4);
  });

  it('stays in range for an rng that returns almost one', () => {
    const out = limitCards(six, { sample: 2, random: () => 0.9999999 });
    expect(out.cards.every((c) => c !== undefined)).toBe(true);
    expect(out.cards).toHaveLength(2);
  });
});
