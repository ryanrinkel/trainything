/**
 * What the dashboard has to do differently once a verdict can be an option id,
 * a set of ids, or a list of pairs (plan-modes §4).
 *
 * The rule the owner page lives by is the same one summary.md lives by — a
 * note belongs to the verdict that carried it — so the choose sections are
 * pinned against the same fixture the golden file uses.
 */
import { describe, expect, it } from 'vitest';
import { buildResults } from '../../src/core/results/index.js';
import { filterCards, DEFAULT_FILTER } from '../../src/ui/owner/judgments.js';
import { groupNotes, splitLabel } from '../../src/ui/owner/notes.js';
import { consensusLabel, countsLabel, optionLabels, toReviewerCard, verdictLabel } from '../../src/ui/owner/results.js';
import { buildPatch, formFromQueue, sameOptions } from '../../src/ui/owner/settingsForm.js';
import { chooseFixture, fixtureItemSrc, matchFixture, selectFixture } from '../helpers/fixture-queue.js';

const chooseDoc = () => buildResults({ ...chooseFixture(), itemSrc: fixtureItemSrc });
const selectDoc = () => buildResults({ ...selectFixture(), itemSrc: fixtureItemSrc });
const matchDoc = () => buildResults({ ...matchFixture(), itemSrc: fixtureItemSrc });

describe('optionLabels', () => {
  it("collects the queue's list and anything a card brought of its own", () => {
    const labels = optionLabels(chooseDoc());
    expect(labels.get('happy')).toBe('Happy');
    // l03 overrides the queue's list with one extra option.
    expect(labels.get('worried')).toBe('Worried');
  });
});

describe('verdictLabel', () => {
  const labels = optionLabels(chooseDoc());

  it('shows the word the reviewer tapped, not the id', () => {
    expect(verdictLabel('smug', labels)).toBe('Smug');
    expect(verdictLabel('unknown-id', labels)).toBe('unknown-id');
  });

  it('keeps the two-way words', () => {
    expect(verdictLabel('a')).toBe('A');
    expect(verdictLabel('accept')).toBe('accept');
  });

  it('reads a set as a comma list and an empty one as "none"', () => {
    expect(verdictLabel(['joke', 'taunt'])).toBe('joke, taunt');
    expect(verdictLabel([])).toBe('none');
  });

  it('reads pairs with an arrow', () => {
    expect(verdictLabel([['left-1', 'right-2']])).toBe('left-1 → right-2');
  });

  it('says unjudged and contested in words', () => {
    expect(consensusLabel(null)).toBe('unjudged');
    expect(consensusLabel('contested')).toBe('contested');
    expect(consensusLabel('smug', labels)).toBe('Smug');
  });
});

describe('countsLabel', () => {
  it('reads biggest first, in the reviewer\'s words', () => {
    expect(countsLabel({ smug: 2, angry: 1 }, optionLabels(chooseDoc()))).toBe('Smug 2 / Angry 1');
  });

  it('breaks a pair key back apart', () => {
    expect(countsLabel({ 'left-1>right-2': 2 }, undefined, true)).toBe('left-1 → right-2 2');
  });
});

describe('splitLabel', () => {
  it('shows a contested choose card as its tally', () => {
    const doc = chooseDoc();
    const l03 = doc.cards.find((c) => c.ref === 'l03');
    expect(l03?.summary.contested).toBe(true);
    expect(splitLabel(l03!, 'choose', optionLabels(doc))).toBe('Angry 1 / Happy 1');
  });

  it('shows a contested match card as its pairs', () => {
    const doc = matchDoc();
    const m01 = doc.cards.find((c) => c.ref === 'm01')!;
    expect(splitLabel(m01, 'match')).toContain('left-1 → right-1 2');
  });
});

describe('groupNotes across the modes', () => {
  it('groups a choose queue by option, in the queue\'s order', () => {
    const doc = chooseDoc();
    const groups = groupNotes(doc.cards, 'choose', optionLabels(doc), (doc.queue.options ?? []).map((o) => o.id));
    expect(groups.extra.map((s) => s.title)).toEqual(['Notes on Happy', 'Notes on Smug', 'Notes on Angry']);
    // A note belongs to the verdict that carried it, even on a contested card.
    expect(groups.extra.find((s) => s.key === 'angry')?.notes.map((n) => n.ref)).toEqual(['l03']);
    // The two-way sections are empty and render as nothing.
    expect(groups.negative.notes).toEqual([]);
    expect(groups.total).toBe(3);
  });

  it('gives select and match one list, because a verdict is a set', () => {
    const groups = groupNotes(selectDoc().cards, 'select');
    expect(groups.extra.map((s) => s.title)).toEqual(['Notes']);
    expect(groups.extra[0]?.notes.map((n) => n.note)).toEqual(['both at once', 'none of these, really']);
  });
});

describe('the judgments filter', () => {
  it('filters a choose queue by option id', () => {
    const cards = chooseDoc().cards;
    expect(filterCards(cards, { ...DEFAULT_FILTER, verdict: 'smug' }).map((c) => c.ref)).toEqual(['l02']);
    expect(filterCards(cards, { ...DEFAULT_FILTER, verdict: 'contested' }).map((c) => c.ref)).toEqual(['l03']);
  });

  it('matches a select card when the id is in the agreed set', () => {
    expect(filterCards(selectDoc().cards, { ...DEFAULT_FILTER, verdict: 'taunt' }).map((c) => c.ref)).toEqual(['b01']);
  });

  it('matches a match card on a right item the room agreed on', () => {
    expect(filterCards(matchDoc().cards, { ...DEFAULT_FILTER, verdict: 'right-2' }).map((c) => c.ref)).toEqual([
      'm01',
      'm02',
    ]);
  });
});

describe('toReviewerCard', () => {
  it('carries the sides and the options across to the reviewer components', () => {
    const doc = matchDoc();
    const card = toReviewerCard(doc.cards[0]!, 'who-said');
    expect(card.items.map((i) => i.side)).toEqual(['left', 'left', 'left', 'right', 'right', 'right']);
    expect(toReviewerCard(chooseDoc().cards[2]!, 'pan').options?.map((o) => o.id)).toContain('worried');
  });
});

describe('the settings form', () => {
  const queue = chooseFixture().queue;

  it('reads the list off the queue and sends nothing when it did not change', () => {
    const form = formFromQueue(queue, () => '');
    expect(form.options.map((o) => o.id)).toEqual(['neutral', 'happy', 'smug', 'angry']);
    expect(buildPatch(form, queue, () => null)).not.toHaveProperty('options');
  });

  it('sends the list when a label, a hint or a new option changed', () => {
    const form = formFromQueue(queue, () => '');
    const relabelled = { ...form, options: form.options.map((o) => (o.id === 'smug' ? { ...o, label: 'Pleased' } : o)) };
    expect(buildPatch(relabelled, queue, () => null).options?.[2]).toEqual({
      id: 'smug',
      label: 'Pleased',
      hint: 'proud, nonchalant',
    });

    const appended = { ...form, options: [...form.options, { id: 'sad', label: 'Sad', hint: '  ' }] };
    // A blank hint is no hint: it must not travel as an empty string.
    expect(buildPatch(appended, queue, () => null).options?.[4]).toEqual({ id: 'sad', label: 'Sad' });
  });

  it('never sends a list for a mode that has none', () => {
    const single = { ...queue, mode: 'single' as const, options: null };
    const form = { ...formFromQueue(single, () => ''), options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] };
    expect(buildPatch(form, single, () => null)).not.toHaveProperty('options');
  });

  it('compares field by field, hints included', () => {
    expect(sameOptions([{ id: 'a', label: 'A' }], [{ id: 'a', label: 'A', hint: '' }])).toBe(true);
    expect(sameOptions([{ id: 'a', label: 'A' }], [{ id: 'a', label: 'A', hint: 'x' }])).toBe(false);
    expect(sameOptions([{ id: 'a', label: 'A' }], [{ id: 'b', label: 'A' }])).toBe(false);
  });
});
