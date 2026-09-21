/**
 * summary.md — for LLMs (design §10.4, plan-modes §2.5).
 *
 * "Numbers help; notes are the payload." One headline of counts, then — in the
 * modes that have one — the distribution the question was asked to get, then
 * notes grouped by verdict and tagged with the card ref, so an agent can say
 * "7 of 12 rejections mention hair color" without touching JSON.
 *
 * single and pair render exactly as they always did. The three new modes get
 * the same skeleton with the middle filled in differently: choose and select
 * lead with a distribution table and group notes by option, and match reports
 * pairs agreed.
 */
import type { CardSummary, Option, ResultsCard, ResultsDocument, Verdict } from '../model.js';
import { splitPairKey } from '../consensus.js';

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

/** Every note on a non-skip judgment, whatever it said. Used where the verdict is a set. */
function notesExceptSkips(cards: ResultsCard[]): Note[] {
  const out: Note[] = [];
  for (const card of cards) {
    for (const j of card.judgments) {
      if (j.verdict === 'skip' || j.note === null) continue;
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

/** Every option seen anywhere in the document, by id — the queue's list plus any card's own. */
function optionIndex(doc: ResultsDocument): Map<string, Option> {
  const index = new Map<string, Option>();
  for (const option of doc.queue.options ?? []) index.set(option.id, option);
  for (const card of doc.cards) {
    for (const option of card.options ?? []) if (!index.has(option.id)) index.set(option.id, option);
  }
  return index;
}

function labelFor(index: Map<string, Option>, id: string): string {
  return index.get(id)?.label ?? id;
}

/** `happy 2 / angry 1`, biggest first — how a contested card's split reads. */
function splitLine(counts: Record<string, number>, render: (key: string) => string): string {
  return Object.entries(counts)
    .sort((x, y) => (y[1] !== x[1] ? y[1] - x[1] : x[0] < y[0] ? -1 : 1))
    .map(([key, count]) => `${render(key)} ${count}`)
    .join(' / ');
}

function pct(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

function headerCounts(doc: ResultsDocument): { cards: string; reviewers: string } {
  const s = doc.summary;
  return {
    cards: `${s.cards} ${s.cards === 1 ? 'card' : 'cards'}`,
    reviewers: `${s.reviewers} ${s.reviewers === 1 ? 'reviewer' : 'reviewers'}`,
  };
}

/** The contested section, whose split line is the only per-mode part. */
function contestedSection(cards: ResultsCard[], split: (s: CardSummary) => string): string[] {
  const contested = cards.filter((c) => c.summary.contested);
  const lines = [`## Contested cards (${contested.length})`];
  for (const card of contested) {
    const notes = allNotes(card);
    const quoted = notes.length > 0 ? ` — ${notes.map((n) => `"${n}"`).join('; ')}` : '';
    lines.push(`- ${card.ref} — ${split(card.summary)}${quoted}`);
  }
  lines.push('');
  return lines;
}

/** single and pair: unchanged since the prototype. */
function twoWaySummary(doc: ResultsDocument): string {
  const pair = doc.queue.mode === 'pair';
  const t = pair ? PAIR_TERMS : SINGLE_TERMS;
  const s = doc.summary;

  const posCount = pair ? s.a : s.accept;
  const negCount = pair ? s.b : s.reject;
  const { cards, reviewers } = headerCounts(doc);

  const lines: string[] = [];
  lines.push(`# ${doc.queue.title} — results`);
  lines.push('');
  lines.push(
    `${cards} · ${reviewers} · ${posCount} ${t.posLabel} (${pct(posCount, s.cards)}%) · ${negCount} ${t.negLabel} · ${s.contested} contested`,
  );
  lines.push('');

  const unjudged = s.cards - s.judged;
  if (unjudged > 0) {
    lines.push(`${unjudged} ${unjudged === 1 ? 'card' : 'cards'} not yet judged.`);
    lines.push('');
  }

  lines.push(...noteSection(t.negSection, notesWithVerdict(doc.cards, t.neg)));
  lines.push(
    ...contestedSection(doc.cards, (c) =>
      pair ? `${c.a} A / ${c.b} B` : `${c.accept} accept / ${c.reject} reject`,
    ),
  );
  lines.push(...noteSection(t.posSection, notesWithVerdict(doc.cards, t.pos)));

  // Skips are data, but a skip note is rare enough that a permanent empty
  // section would be noise. It shows up only when there is something in it.
  const skipNotes = notesWithVerdict(doc.cards, 'skip');
  if (skipNotes.length > 0) lines.push(...noteSection('Skip notes', skipNotes));

  return lines.join('\n');
}

/**
 * choose and select: the distribution is the answer. The table counts cards
 * whose consensus named each option, over the cards that got a real vote — so
 * for choose the shares sum to 100% minus the contested ones, and for select
 * they do not sum at all, which is what multi-label means.
 */
function optionSummary(doc: ResultsDocument): string {
  const index = optionIndex(doc);
  const s = doc.summary;
  const { cards, reviewers } = headerCounts(doc);
  const voted = doc.cards.filter((c) => c.summary.n > 0).length;

  const lines: string[] = [];
  lines.push(`# ${doc.queue.title} — results`);
  lines.push('');
  lines.push(`${cards} · ${reviewers} · ${s.judged} judged · ${s.contested} contested`);
  lines.push('');

  const unjudged = s.cards - s.judged;
  if (unjudged > 0) {
    lines.push(`${unjudged} ${unjudged === 1 ? 'card' : 'cards'} not yet judged.`);
    lines.push('');
  }

  // The queue's own order when it has one — a chip row in the owner's order
  // reads as a scale, and the table should keep that reading.
  const ids =
    doc.queue.options !== null
      ? doc.queue.options.map((o) => o.id)
      : Object.keys(s.counts).sort((x, y) => (s.counts[y] ?? 0) - (s.counts[x] ?? 0));
  for (const id of Object.keys(s.counts)) if (!ids.includes(id)) ids.push(id);

  lines.push(`## Answers (${voted} ${voted === 1 ? 'card' : 'cards'} with a verdict)`);
  lines.push('');
  lines.push('| Answer | id | Cards | Share |');
  lines.push('|---|---|---|---|');
  for (const id of ids) {
    const count = s.counts[id] ?? 0;
    lines.push(`| ${labelFor(index, id)} | ${id} | ${count} | ${pct(count, voted)}% |`);
  }
  lines.push('');

  lines.push(...contestedSection(doc.cards, (c) => splitLine(c.counts, (id) => labelFor(index, id))));

  if (doc.queue.mode === 'choose') {
    // By verdict, as ever — which in choose mode means by option.
    for (const id of ids) {
      const notes = notesWithVerdict(doc.cards, id);
      if (notes.length > 0) lines.push(...noteSection(`Notes on ${labelFor(index, id)}`, notes));
    }
  } else {
    // A select verdict is a set, so "by verdict" would make a section per
    // combination. One list, tagged with the ref, is the readable form.
    const notes = notesExceptSkips(doc.cards);
    if (notes.length > 0) lines.push(...noteSection('Notes', notes));
  }

  const skipNotes = notesWithVerdict(doc.cards, 'skip');
  if (skipNotes.length > 0) lines.push(...noteSection('Skip notes', skipNotes));

  return lines.join('\n');
}

/** match: how many alignments a majority agreed on, and which cards split the room. */
function matchSummary(doc: ResultsDocument): string {
  const s = doc.summary;
  const { cards, reviewers } = headerCounts(doc);
  const agreed = doc.cards.reduce(
    (total, card) => total + (Array.isArray(card.summary.consensus) ? card.summary.consensus.length : 0),
    0,
  );

  const lines: string[] = [];
  lines.push(`# ${doc.queue.title} — results`);
  lines.push('');
  lines.push(
    `${cards} · ${reviewers} · ${s.judged} judged · ${agreed} ${agreed === 1 ? 'pair' : 'pairs'} agreed · ${s.contested} contested`,
  );
  lines.push('');

  const unjudged = s.cards - s.judged;
  if (unjudged > 0) {
    lines.push(`${unjudged} ${unjudged === 1 ? 'card' : 'cards'} not yet judged.`);
    lines.push('');
  }

  lines.push(`## Agreed pairs (${agreed})`);
  for (const card of doc.cards) {
    if (!Array.isArray(card.summary.consensus)) continue;
    for (const pair of card.summary.consensus) {
      if (Array.isArray(pair)) lines.push(`- ${card.ref}: ${pair[0]} → ${pair[1]}`);
    }
  }
  lines.push('');

  lines.push(
    ...contestedSection(doc.cards, (c) =>
      splitLine(c.counts, (key) => {
        const [left, right] = splitPairKey(key);
        return `${left} → ${right}`;
      }),
    ),
  );

  const notes = notesExceptSkips(doc.cards);
  if (notes.length > 0) lines.push(...noteSection('Notes', notes));
  const skipNotes = notesWithVerdict(doc.cards, 'skip');
  if (skipNotes.length > 0) lines.push(...noteSection('Skip notes', skipNotes));

  return lines.join('\n');
}

export function summaryMarkdown(doc: ResultsDocument): string {
  const body =
    doc.queue.mode === 'choose' || doc.queue.mode === 'select'
      ? optionSummary(doc)
      : doc.queue.mode === 'match'
        ? matchSummary(doc)
        : twoWaySummary(doc);
  // Every section already pushed a trailing '' — collapse to exactly one
  // final newline.
  return `${body.replace(/\n+$/, '')}\n`;
}
