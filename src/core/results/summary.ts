/**
 * summary.md — for LLMs (design §10.4).
 *
 * "Numbers help; notes are the payload." One headline of counts, then notes
 * grouped by verdict and tagged with the card ref, so an agent can say
 * "7 of 12 rejections mention hair color" without touching JSON.
 */
import type { ResultsCard, ResultsDocument, Verdict } from '../model.js';

interface Terms {
  /** The positive verdict: accept in single mode, A in pair mode. */
  pos: Verdict;
  posLabel: string;
  posSection: string;
  /** The negative verdict: reject in single mode, B in pair mode. */
  neg: Verdict;
  negLabel: string;
  negSection: string;
}

const SINGLE_TERMS: Terms = {
  pos: 'accept',
  posLabel: 'accept',
  posSection: 'Accept notes',
  neg: 'reject',
  negLabel: 'reject',
  negSection: 'Rejection notes',
};

const PAIR_TERMS: Terms = {
  pos: 'a',
  posLabel: 'A',
  posSection: 'Notes on A',
  neg: 'b',
  negLabel: 'B',
  negSection: 'Notes on B',
};

interface Note {
  ref: string;
  note: string;
}

/** A note has to survive as one Markdown bullet, so newlines collapse away. */
function flatten(note: string): string {
  return note.replace(/\s+/g, ' ').trim();
}

/**
 * Notes are grouped by the verdict of the judgment that carried them, not by
 * the card's consensus — a rejection note stays a rejection note on a card
 * that ended up accepted. Notes on contested cards therefore appear both here
 * and (quoted) in the contested section; that repetition is deliberate, so a
 * reader counting "how many rejections mention hair" is never short a note.
 */
function notesWithVerdict(cards: ResultsCard[], verdict: Verdict): Note[] {
  const out: Note[] = [];
  for (const card of cards) {
    for (const j of card.judgments) {
      if (j.verdict !== verdict) continue;
      if (j.note === null) continue;
      const note = flatten(j.note);
      if (note !== '') out.push({ ref: card.ref, note });
    }
  }
  return out;
}

function allNotes(card: ResultsCard): string[] {
  const out: string[] = [];
  for (const j of card.judgments) {
    if (j.note === null) continue;
    const note = flatten(j.note);
    if (note !== '') out.push(note);
  }
  return out;
}

function noteSection(title: string, notes: Note[]): string[] {
  const lines = [`## ${title} (${notes.length})`];
  for (const n of notes) lines.push(`- ${n.note} (${n.ref})`);
  lines.push('');
  return lines;
}

export function summaryMarkdown(doc: ResultsDocument): string {
  const pair = doc.queue.mode === 'pair';
  const t = pair ? PAIR_TERMS : SINGLE_TERMS;
  const s = doc.summary;

  const posCount = pair ? s.a : s.accept;
  const negCount = pair ? s.b : s.reject;
  const pct = s.cards > 0 ? Math.round((posCount / s.cards) * 100) : 0;
  const reviewers = `${s.reviewers} ${s.reviewers === 1 ? 'reviewer' : 'reviewers'}`;

  const lines: string[] = [];
  lines.push(`# ${doc.queue.title} — results`);
  lines.push('');
  const cards = `${s.cards} ${s.cards === 1 ? 'card' : 'cards'}`;
  lines.push(
    `${cards} · ${reviewers} · ${posCount} ${t.posLabel} (${pct}%) · ${negCount} ${t.negLabel} · ${s.contested} contested`,
  );
  lines.push('');

  const unjudged = s.cards - s.judged;
  if (unjudged > 0) {
    lines.push(`${unjudged} ${unjudged === 1 ? 'card' : 'cards'} not yet judged.`);
    lines.push('');
  }

  lines.push(...noteSection(t.negSection, notesWithVerdict(doc.cards, t.neg)));

  const contested = doc.cards.filter((c) => c.summary.contested);
  lines.push(`## Contested cards (${contested.length})`);
  for (const card of contested) {
    const split = pair
      ? `${card.summary.a} A / ${card.summary.b} B`
      : `${card.summary.accept} accept / ${card.summary.reject} reject`;
    const notes = allNotes(card);
    const quoted = notes.length > 0 ? ` — ${notes.map((n) => `"${n}"`).join('; ')}` : '';
    lines.push(`- ${card.ref} — ${split}${quoted}`);
  }
  lines.push('');

  lines.push(...noteSection(t.posSection, notesWithVerdict(doc.cards, t.pos)));

  // Skips are data, but a skip note is rare enough that a permanent empty
  // section would be noise. It shows up only when there is something in it.
  const skipNotes = notesWithVerdict(doc.cards, 'skip');
  if (skipNotes.length > 0) lines.push(...noteSection('Skip notes', skipNotes));

  // The last section already pushed a trailing '' — join gives exactly one
  // final newline.
  return lines.join('\n').replace(/\n+$/, '\n');
}
