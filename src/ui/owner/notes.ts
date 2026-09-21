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

export interface GroupedNote {
  /** the card the note was written on */
  ref: string;
  note: string;
  /** reviewer id; the page maps it to a name */
  reviewer: string;
}

export interface NoteSection {
  key: 'negative' | 'positive' | 'skip';
  title: string;
  notes: GroupedNote[];
}

export interface NoteGroups {
  negative: NoteSection;
  positive: NoteSection;
  skip: NoteSection;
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

export function groupNotes(cards: ResultsCard[], mode: Mode): NoteGroups {
  const pair = mode === 'pair';
  const negative: NoteSection = {
    key: 'negative',
    title: pair ? 'Notes on B' : 'Rejection notes',
    notes: notesWithVerdict(cards, pair ? 'b' : 'reject'),
  };
  const positive: NoteSection = {
    key: 'positive',
    title: pair ? 'Notes on A' : 'Accept notes',
    notes: notesWithVerdict(cards, pair ? 'a' : 'accept'),
  };
  const skip: NoteSection = { key: 'skip', title: 'Skip notes', notes: notesWithVerdict(cards, 'skip') };
  return {
    negative,
    positive,
    skip,
    total: negative.notes.length + positive.notes.length + skip.notes.length,
  };
}

/** The contested cards, in queue order — the section that carries media. */
export function contestedCards(doc: ResultsDocument): ResultsCard[] {
  return doc.cards.filter((card) => card.summary.contested);
}

/** "1 accept / 1 reject", or "1 A / 1 B" in pair mode. */
export function splitLabel(card: ResultsCard, mode: Mode): string {
  return mode === 'pair'
    ? `${card.summary.a} A / ${card.summary.b} B`
    : `${card.summary.accept} accept / ${card.summary.reject} reject`;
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
