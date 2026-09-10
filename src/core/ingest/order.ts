/**
 * Ordering and thinning for every ingest path (design §8.6).
 *
 * A 4,000-line extraction is not a review queue. `sort` puts the cards the
 * owner cares about first, `limit` takes the head, `sample` takes a uniform
 * slice — all before anything is fetched or copied, so dropped cards cost
 * nothing. Pure, and the sample's rng is injectable so the choice is testable.
 */
import type { CardInput, SortSpec } from '../model.js';
import { getPath } from './mapping.js';

/** Absent values sort last whichever direction was asked for. */
function isMissing(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  return typeof value === 'number' && Number.isNaN(value);
}

function compareValues(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return (a ? 1 : 0) - (b ? 1 : 0);
  return String(a).localeCompare(String(b));
}

function compareBySpec(a: CardInput, b: CardInput, spec: SortSpec): number {
  const av = getPath(a, spec.by);
  const bv = getPath(b, spec.by);
  const aMissing = isMissing(av);
  const bMissing = isMissing(bv);
  if (aMissing || bMissing) {
    if (aMissing && bMissing) return 0;
    return aMissing ? 1 : -1;
  }
  const c = compareValues(av, bv);
  return (spec.order ?? 'asc') === 'desc' ? -c : c;
}

/**
 * Stable multi-key sort. `by` is a dot-path into the produced card — `ref`,
 * `prompt`, `text`, `meta.confidence`, `items[0].ref`. Specs apply in
 * priority order; ties keep the input order.
 */
export function sortCards(cards: CardInput[], specs: SortSpec[] | undefined): CardInput[] {
  if (specs === undefined || specs.length === 0) return [...cards];
  return cards
    .map((card, index) => ({ card, index }))
    .sort((x, y) => {
      for (const spec of specs) {
        const c = compareBySpec(x.card, y.card, spec);
        if (c !== 0) return c;
      }
      return x.index - y.index;
    })
    .map((entry) => entry.card);
}

/**
 * `limit` keeps the head; `sample` keeps a uniform random subset and wins when
 * both are given (asking for a sample means "not the first N"). The sample
 * keeps the cards in their pre-sample order, so a preceding `sort` still shows.
 */
export function limitCards(
  cards: CardInput[],
  opts: { limit?: number; sample?: number; random?: () => number },
): { cards: CardInput[]; dropped: number } {
  const { limit, sample } = opts;
  const random = opts.random ?? Math.random;

  if (sample !== undefined) {
    if (sample >= cards.length) return { cards: [...cards], dropped: 0 };
    const order = cards.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const a = order[i] as number;
      order[i] = order[j] as number;
      order[j] = a;
    }
    const picked = order.slice(0, sample).sort((a, b) => a - b);
    return { cards: picked.map((i) => cards[i] as CardInput), dropped: cards.length - sample };
  }

  if (limit !== undefined && limit < cards.length) {
    return { cards: cards.slice(0, limit), dropped: cards.length - limit };
  }
  return { cards: [...cards], dropped: 0 };
}
