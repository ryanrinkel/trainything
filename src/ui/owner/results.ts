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
import type { ResultsCard, ReviewerCard, ReviewerItem, Verdict } from '../../core/model.js';
import { mediaUrl } from './api.js';

export function toReviewerCard(card: ResultsCard, slug: string): ReviewerCard {
  const items: ReviewerItem[] = card.items.map((item) => ({
    id: item.id,
    kind: item.kind,
    ref: item.ref,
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
    meta: card.meta,
    items,
  };
}

/** What the owner sees on a verdict pill: "accept", "reject", "skip", "A", "B". */
export function verdictLabel(verdict: Verdict): string {
  switch (verdict) {
    case 'a':
      return 'A';
    case 'b':
      return 'B';
    default:
      return verdict;
  }
}

/** Consensus reads the same way, with a word for the tie and for nothing yet. */
export function consensusLabel(consensus: ResultsCard['summary']['consensus']): string {
  if (consensus === null) return 'unjudged';
  if (consensus === 'contested') return 'contested';
  return verdictLabel(consensus);
}
