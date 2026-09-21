/**
 * results.json — the canonical results document (design §10.1).
 *
 * Everything else (labels, preferences, summary) is derived from this, so this
 * builder is the only place that reads raw rows. Output must be deterministic:
 * stable ordering everywhere, no Dates, no undefined — absent values are null.
 *
 * Pure: paths are decided by the caller and handed in as `itemSrc`, because
 * "relative blobs/<sha>.png when written with --out, absolute local path when
 * returned inline" (design §10.1) is an infra decision.
 */
import { summarizeCard } from '../consensus.js';
import type {
  CardWithItems,
  Completion,
  Item,
  Judgment,
  ResultsCard,
  ResultsDocument,
  ResultsItem,
  ResultsJudgment,
  ResultsReviewer,
  Reviewer,
  Queue,
} from '../model.js';

export interface BuildResultsInput {
  queue: Queue;
  cards: CardWithItems[];
  judgments: Judgment[];
  reviewers: Reviewer[];
  /** `blobs/<sha><ext>`, an absolute path, or null for inline text items. */
  itemSrc: (item: Item) => string | null;
}

/** created_at ascending, id as the tie-break so equal timestamps stay stable. */
function byTimeThenId(a: { created_at: string; id: string }, b: { created_at: string; id: string }): number {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function byPositionThenId(a: { position: number; id: string }, b: { position: number; id: string }): number {
  if (a.position !== b.position) return a.position - b.position;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Rebuilt key by key so the JSON key order does not depend on the caller. */
function normaliseCompletion(completion: Completion): Completion {
  const out: Completion = {};
  if (completion.min_reviews_per_card !== undefined) out.min_reviews_per_card = completion.min_reviews_per_card;
  if (completion.deadline !== undefined) out.deadline = completion.deadline;
  return out;
}

export function buildResults(input: BuildResultsInput): ResultsDocument {
  const cards = [...input.cards].sort(byPositionThenId);
  const cardIds = new Set(cards.map((c) => c.id));

  // Judgments for cards outside this queue cannot appear in the document, so
  // they must not colour the reviewer list or the note count either.
  const judgments = input.judgments.filter((j) => cardIds.has(j.card_id)).sort(byTimeThenId);

  const byCard = new Map<string, Judgment[]>();
  for (const card of cards) byCard.set(card.id, []);
  for (const j of judgments) byCard.get(j.card_id)?.push(j);

  const byReviewer = new Map<string, Judgment[]>();
  for (const j of judgments) {
    const list = byReviewer.get(j.reviewer_id);
    if (list) list.push(j);
    else byReviewer.set(j.reviewer_id, [j]);
  }

  // Only reviewers who actually judged something, ordered by when they first
  // did. `judgments` is already time-sorted, so [0] is first and [last] last.
  const reviewers: ResultsReviewer[] = input.reviewers
    .filter((r) => (byReviewer.get(r.id)?.length ?? 0) > 0)
    .map((r) => {
      const mine = byReviewer.get(r.id) ?? [];
      const first = mine[0];
      const last = mine[mine.length - 1];
      return {
        id: r.id,
        name: r.name,
        email: r.email,
        judged: mine.length,
        first_at: first ? first.created_at : null,
        last_at: last ? last.created_at : null,
      };
    })
    .sort((a, b) => {
      if (a.first_at !== b.first_at) return (a.first_at ?? '') < (b.first_at ?? '') ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  const mode = input.queue.mode;

  const resultsCards: ResultsCard[] = cards.map((card) => {
    const mine = byCard.get(card.id) ?? [];
    const items: ResultsItem[] = [...card.items].sort(byPositionThenId).map((item) => ({
      id: item.id,
      kind: item.kind,
      ref: item.ref,
      side: item.side,
      src: input.itemSrc(item),
      text: item.text,
      mime: item.mime,
      width: item.width,
      height: item.height,
      duration_ms: item.duration_ms,
      meta: item.meta,
    }));
    const cardJudgments: ResultsJudgment[] = mine.map((j) => ({
      reviewer: j.reviewer_id,
      verdict: j.verdict,
      note: j.note,
      ms: j.ms,
      at: j.created_at,
    }));
    return {
      id: card.id,
      ref: card.ref,
      // The card's own stored prompt, echoed as stored: null means the queue's
      // default (`queue.prompt`) applied — resolving it here would erase that.
      prompt: card.prompt,
      label: card.label,
      // The card's own list, echoed as stored: null means the queue's applied.
      options: card.options,
      meta: card.meta,
      items,
      judgments: cardJudgments,
      summary: summarizeCard(mode, mine),
    };
  });

  // NOTE: every field of `summary` except `notes` counts CARDS, not judgments.
  // `accept: 28` means 28 cards whose consensus is accept — which is what makes
  // design §10.4's "40 cards · 28 accept (70%) · 12 reject" add up. `notes` is
  // the odd one out: it counts judgments carrying a note, because that is the
  // size of the payload an agent is about to read.
  let judged = 0;
  let accept = 0;
  let reject = 0;
  let a = 0;
  let b = 0;
  let skipOnly = 0;
  let contested = 0;
  // choose and select: cards whose consensus named each option — the
  // distribution the owner asked the question to get.
  const counts: Record<string, number> = {};
  for (const card of resultsCards) {
    if (card.judgments.length > 0) judged++;
    const consensus = card.summary.consensus;
    switch (consensus) {
      case 'accept':
        accept++;
        break;
      case 'reject':
        reject++;
        break;
      case 'a':
        a++;
        break;
      case 'b':
        b++;
        break;
      default:
        break;
    }
    if (mode === 'choose' && typeof consensus === 'string' && consensus !== 'contested') {
      counts[consensus] = (counts[consensus] ?? 0) + 1;
    } else if (mode === 'select' && Array.isArray(consensus)) {
      for (const id of consensus) {
        if (typeof id === 'string') counts[id] = (counts[id] ?? 0) + 1;
      }
    }
    if (card.summary.contested) contested++;
    // Judged, but every judgment was a skip: no consensus is possible.
    if (card.judgments.length > 0 && card.summary.n === 0) skipOnly++;
  }
  const notes = judgments.filter((j) => j.note !== null && j.note.trim() !== '').length;

  return {
    trainything: '1',
    queue: {
      id: input.queue.id,
      slug: input.queue.share_token,
      title: input.queue.title,
      mode: input.queue.mode,
      intro: input.queue.intro,
      feedback: input.queue.feedback,
      identity: input.queue.identity,
      order: input.queue.order,
      completion: normaliseCompletion(input.queue.completion),
      options: input.queue.options,
      prompt: input.queue.prompt,
      target: input.queue.target,
      status: input.queue.status,
      created_at: input.queue.created_at,
      closed_at: input.queue.closed_at,
      project: input.queue.project,
    },
    reviewers,
    cards: resultsCards,
    summary: {
      cards: resultsCards.length,
      judged,
      reviewers: reviewers.length,
      accept,
      reject,
      skip: skipOnly,
      a,
      b,
      counts,
      contested,
      notes,
    },
  };
}
