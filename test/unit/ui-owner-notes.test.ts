/**
 * The dashboard groups notes the way summary.md groups them (design §10.4).
 * That is a promise: an owner reading the page and an agent reading the file
 * must count the same rejections. The rule that makes it work — a note belongs
 * to the verdict of the judgment that carried it, not to the card's consensus
 * — is what these tests pin.
 */
import { describe, expect, it } from 'vitest';
import type { Mode, ResultsCard, ResultsDocument, Verdict } from '../../src/core/model.js';
import { summarizeCard } from '../../src/core/consensus.js';
import { cardNotes, contestedCards, groupNotes, splitLabel } from '../../src/ui/owner/notes.js';

function card(
  ref: string,
  mode: Mode,
  judgments: Array<[Verdict, string | null, string]>,
): ResultsCard {
  const rows = judgments.map(([verdict, note, reviewer]) => ({
    reviewer,
    verdict,
    note,
    ms: 1200,
    at: '2026-09-20T12:00:00.000Z',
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

describe('groupNotes', () => {
  const cards = [
    card('a.png', 'single', [
      ['reject', 'hair is the wrong colour', 'r1'],
      ['reject', '  extra   whitespace\nfolded ', 'r2'],
    ]),
    card('b.png', 'single', [
      ['accept', 'nice', 'r1'],
      ['reject', 'but the hands', 'r2'],
    ]),
    card('c.png', 'single', [['skip', "couldn't tell", 'r1']]),
    card('d.png', 'single', [['accept', null, 'r1']]),
  ];

  it('keeps a rejection note a rejection note on a card that was accepted', () => {
    const groups = groupNotes(cards, 'single');
    expect(groups.negative.title).toBe('Rejection notes');
    expect(groups.negative.notes.map((n) => n.ref)).toEqual(['a.png', 'a.png', 'b.png']);
    expect(groups.positive.notes).toEqual([
      { ref: 'b.png', note: 'nice', reviewer: 'r1' },
    ]);
  });

  it('folds a multi-line note onto one line', () => {
    const groups = groupNotes(cards, 'single');
    expect(groups.negative.notes[1]?.note).toBe('extra whitespace folded');
  });

  it('keeps skip notes separate and counts every note once', () => {
    const groups = groupNotes(cards, 'single');
    expect(groups.skip.notes.map((n) => n.note)).toEqual(["couldn't tell"]);
    expect(groups.total).toBe(5);
  });

  it('names the sections for the mode', () => {
    const pair = groupNotes([card('p1', 'pair', [['b', 'B is blurry', 'r1']])], 'pair');
    expect(pair.negative.title).toBe('Notes on B');
    expect(pair.positive.title).toBe('Notes on A');
    expect(pair.negative.notes).toHaveLength(1);
  });

  it('drops a note that is only whitespace', () => {
    const groups = groupNotes([card('x', 'single', [['reject', '   ', 'r1']])], 'single');
    expect(groups.total).toBe(0);
  });
});

describe('contested cards', () => {
  const split = card('e.png', 'single', [
    ['accept', 'looks right', 'r1'],
    ['reject', 'left hand', 'r2'],
  ]);
  const doc = {
    cards: [split, card('f.png', 'single', [['accept', null, 'r1']])],
  } as unknown as ResultsDocument;

  it('picks out only the cards the reviewers disagreed on', () => {
    expect(contestedCards(doc).map((c) => c.ref)).toEqual(['e.png']);
  });

  it('spells the split the way the owner reads it', () => {
    expect(splitLabel(split, 'single')).toBe('1 accept / 1 reject');
    const pair = card('g', 'pair', [
      ['a', null, 'r1'],
      ['b', null, 'r2'],
    ]);
    expect(splitLabel(pair, 'pair')).toBe('1 A / 1 B');
  });

  it('lists every note on the card with its reviewer', () => {
    expect(cardNotes(split)).toEqual([
      { ref: 'e.png', note: 'looks right', reviewer: 'r1' },
      { ref: 'e.png', note: 'left hand', reviewer: 'r2' },
    ]);
  });
});
