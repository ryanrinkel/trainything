/**
 * Notes, grouped the way `summary.md` groups them (design §10.4, plan §12 D1).
 *
 * The owner reading the dashboard and the agent reading `summary.md` must come
 * away with the same picture, so this mirrors `src/core/results/summary.ts`
 * exactly: a note belongs to the verdict of the judgment that carried it, not
 * to the card's consensus, and the sections are named for the mode
 * (reject/accept in single mode, B/A in pair mode).
 *
 * Unlike summary.md, an empty section is simply not rendered: a page with a
 * heading and nothing under it reads like a bug.
 */
import type { Mode, ResultsCard, ResultsDocument, Verdict } from '../../core/model.js';
import { countsLabel } from './results.js';

export interface GroupedNote {
  /** the card the note was written on */
  ref: string;
  note: string;
  /** reviewer id; the page maps it to a name */
  reviewer: string;
}

export interface NoteSection {
  /** 'negative' / 'positive' in the two-way modes; an option id, or 'other', in the rest */
  key: string;
  title: string;
  notes: GroupedNote[];
}

export interface NoteGroups {
  /** the reject / B section — empty in the modes that have no rejection */
  negative: NoteSection;
  /** the accept / A section — likewise */
  positive: NoteSection;
  skip: NoteSection;
  /**
   * choose: one section per option that carries notes, in the queue's order.
   * select and match: one "Notes" section, because grouping by verdict there
   * would mean a section per combination of tags. Empty in single and pair.
   */
  extra: NoteSection[];
  /** total notes across every verdict */
  total: number;
}

/** A note has to survive as one line, so newlines collapse (as summary.md). */
function flatten(note: string): string {
  return note.replace(/\s+/g, ' ').trim();
}

function notesWithVerdict(cards: ResultsCard[], verdict: Verdict): GroupedNote[] {
  const out: GroupedNote[] = [];
  for (const card of cards) {
    for (const judgment of card.judgments) {
      if (judgment.verdict !== verdict || judgment.note === null) continue;
      const note = flatten(judgment.note);
      if (note !== '') out.push({ ref: card.ref, note, reviewer: judgment.reviewer });
    }
  }
  return out;
}

/** Every note on a non-skip judgment, whatever it said. */
function notesExceptSkips(cards: ResultsCard[]): GroupedNote[] {
  const out: GroupedNote[] = [];
  for (const card of cards) {
    for (const judgment of card.judgments) {
      if (judgment.verdict === 'skip' || judgment.note === null) continue;
      const note = flatten(judgment.note);
      if (note !== '') out.push({ ref: card.ref, note, reviewer: judgment.reviewer });
    }
  }
  return out;
}

export function groupNotes(
  cards: ResultsCard[],
  mode: Mode,
  /** option id -> label, for the choose sections' headings */
  labels?: ReadonlyMap<string, string>,
  /** the queue's option order, so the sections read like the chip row did */
  optionIds?: readonly string[],
): NoteGroups {
  const twoWay = mode === 'single' || mode === 'pair';
  const pair = mode === 'pair';
  const empty = (key: string): NoteSection => ({ key, title: '', notes: [] });

  const negative: NoteSection = twoWay
    ? {
        key: 'negative',
        title: pair ? 'Notes on B' : 'Rejection notes',
        notes: notesWithVerdict(cards, pair ? 'b' : 'reject'),
      }
    : empty('negative');
  const positive: NoteSection = twoWay
    ? {
        key: 'positive',
        title: pair ? 'Notes on A' : 'Accept notes',
        notes: notesWithVerdict(cards, pair ? 'a' : 'accept'),
      }
    : empty('positive');
  const skip: NoteSection = { key: 'skip', title: 'Skip notes', notes: notesWithVerdict(cards, 'skip') };

  const extra: NoteSection[] = [];
  if (mode === 'choose') {
    const ids = optionIds ?? [...new Set(cards.flatMap((c) => (c.options ?? []).map((o) => o.id)))];
    for (const id of ids) {
      const notes = notesWithVerdict(cards, id);
      if (notes.length > 0) extra.push({ key: id, title: `Notes on ${labels?.get(id) ?? id}`, notes });
    }
  } else if (mode === 'select' || mode === 'match') {
    const notes = notesExceptSkips(cards);
    if (notes.length > 0) extra.push({ key: 'other', title: 'Notes', notes });
  }

  return {
    negative,
    positive,
    skip,
    extra,
    total:
      negative.notes.length +
      positive.notes.length +
      skip.notes.length +
      extra.reduce((sum, section) => sum + section.notes.length, 0),
  };
}

/** The contested cards, in queue order — the section that carries media. */
export function contestedCards(doc: ResultsDocument): ResultsCard[] {
  return doc.cards.filter((card) => card.summary.contested);
}

/**
 * How a card's judgments split: "1 accept / 1 reject", "1 A / 1 B", or — in
 * the counting modes — the tally that made it contested.
 */
export function splitLabel(card: ResultsCard, mode: Mode, labels?: ReadonlyMap<string, string>): string {
  if (mode === 'pair') return `${card.summary.a} A / ${card.summary.b} B`;
  if (mode === 'single') return `${card.summary.accept} accept / ${card.summary.reject} reject`;
  return countsLabel(card.summary.counts, labels, mode === 'match');
}

/** Every note on one card, with the reviewer that wrote it. */
export function cardNotes(card: ResultsCard): GroupedNote[] {
  const out: GroupedNote[] = [];
  for (const judgment of card.judgments) {
    if (judgment.note === null) continue;
    const note = flatten(judgment.note);
    if (note !== '') out.push({ ref: card.ref, note, reviewer: judgment.reviewer });
  }
  return out;
}
