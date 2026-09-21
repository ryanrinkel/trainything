/**
 * Results -> the reviewer's own card shape (plan §12 D1, D3).
 *
 * The dashboard shows contested cards and the judgments list "with their
 * media", and the reviewer SPA already knows how to draw every kind of item
 * (`src/ui/media/*`). Rather than a second set of viewers, a `ResultsCard` is
 * translated into the `ReviewerCard` those components take: the only real work
 * is the media URL, which is the reviewer media route (`/api/r/<slug>/media/
 * <item_id>`) — it needs no owner cookie and it knows every item in the queue.
 *
 * `bytes` is null because the results document does not carry blob sizes; the
 * file fallback simply omits the size line.
 */
import type { Option, ResultsCard, ResultsDocument, ReviewerCard, ReviewerItem, Verdict } from '../../core/model.js';
import { splitPairKey } from '../../core/consensus.js';
import { mediaUrl } from './api.js';

export function toReviewerCard(card: ResultsCard, slug: string): ReviewerCard {
  const items: ReviewerItem[] = card.items.map((item) => ({
    id: item.id,
    kind: item.kind,
    ref: item.ref,
    side: item.side,
    text: item.text,
    mime: item.mime,
    width: item.width,
    height: item.height,
    duration_ms: item.duration_ms,
    bytes: null,
    meta: item.meta,
    media_url: item.src === null ? null : mediaUrl(slug, item.id),
  }));
  return {
    id: card.id,
    ref: card.ref,
    prompt: card.prompt,
    label: card.label,
    options: card.options,
    meta: card.meta,
    items,
  };
}

/**
 * Every option in the document by id — the queue's list plus any card's own —
 * so a verdict of `"smug"` can be shown as the word the reviewer actually
 * tapped. An id with no label left is shown as the id: better a raw token than
 * a blank pill.
 */
export function optionLabels(doc: Pick<ResultsDocument, 'queue' | 'cards'>): Map<string, string> {
  const labels = new Map<string, string>();
  const add = (options: Option[] | null): void => {
    for (const option of options ?? []) if (!labels.has(option.id)) labels.set(option.id, option.label);
  };
  add(doc.queue.options);
  for (const card of doc.cards) add(card.options);
  return labels;
}

/**
 * What the owner sees on a verdict pill. "accept", "reject", "skip", "A", "B"
 * in the two-way modes; the option's own word in choose; a comma list in
 * select; `line 1 → Hook` in match. An empty answer is a real answer, so it
 * gets words of its own rather than showing as nothing.
 */
export function verdictLabel(verdict: Verdict, labels?: ReadonlyMap<string, string>): string {
  if (typeof verdict === 'string') {
    if (verdict === 'a') return 'A';
    if (verdict === 'b') return 'B';
    return labels?.get(verdict) ?? verdict;
  }
  if (verdict.length === 0) return 'none';
  if (Array.isArray(verdict[0])) {
    return (verdict as Array<[string, string]>).map(([left, right]) => `${left} \u2192 ${right}`).join(', ');
  }
  return (verdict as string[]).map((id) => labels?.get(id) ?? id).join(', ');
}

/** Consensus reads the same way, with a word for the tie and for nothing yet. */
export function consensusLabel(
  consensus: ResultsCard['summary']['consensus'],
  labels?: ReadonlyMap<string, string>,
): string {
  if (consensus === null) return 'unjudged';
  if (consensus === 'contested') return 'contested';
  return verdictLabel(consensus, labels);
}

/** `happy 2 / angry 1`, biggest first — a card's split, in every mode that counts. */
export function countsLabel(
  counts: Record<string, number>,
  labels?: ReadonlyMap<string, string>,
  pairs = false,
): string {
  return Object.entries(counts)
    .sort((x, y) => (y[1] !== x[1] ? y[1] - x[1] : x[0] < y[0] ? -1 : 1))
    .map(([key, count]) => {
      if (!pairs) return `${labels?.get(key) ?? key} ${count}`;
      const [left, right] = splitPairKey(key);
      return `${left} \u2192 ${right} ${count}`;
    })
    .join(' / ');
}
