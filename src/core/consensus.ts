/**
 * Consensus: the one documented rule for turning a card's judgments into a
 * verdict (design §10.1, §12).
 *
 *   majority of non-skip verdicts · tie → contested · n = 1 → that verdict
 *
 * Nothing here resolves disagreement; it only describes it. Consumers can
 * apply their own rule from the raw counts, which is why every count survives
 * into the results document.
 *
 * Pure: no I/O, no clock.
 */
import type { CardSummary, Judgment, Mode } from './model.js';

/** Judgment shape this module needs — a verdict and nothing else. */
type VerdictOnly = Pick<Judgment, 'verdict'>;

/** 3 dp keeps `agreement` readable in JSON and stable across platforms. */
function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Per-card counts, consensus, agreement and contested flag.
 *
 * `n` is the number of non-skip judgments: skips are data ("couldn't decide",
 * design §7.2) but they never vote. With n = 0 there is no consensus at all —
 * consensus `null`, agreement 0, contested false.
 */
export function summarizeCard(mode: Mode, judgments: ReadonlyArray<VerdictOnly>): CardSummary {
  let accept = 0;
  let reject = 0;
  let skip = 0;
  let a = 0;
  let b = 0;

  for (const j of judgments) {
    switch (j.verdict) {
      case 'accept':
        accept++;
        break;
      case 'reject':
        reject++;
        break;
      case 'skip':
        skip++;
        break;
      case 'a':
        a++;
        break;
      case 'b':
        b++;
        break;
    }
  }

  const n = judgments.length - skip;

  const [left, leftVerdict, right, rightVerdict] =
    mode === 'pair'
      ? ([a, 'a', b, 'b'] as const)
      : ([accept, 'accept', reject, 'reject'] as const);

  let consensus: CardSummary['consensus'] = null;
  let agreement = 0;
  let contested = false;

  if (n > 0) {
    if (left > right) {
      consensus = leftVerdict;
      agreement = round3(left / n);
    } else if (right > left) {
      consensus = rightVerdict;
      agreement = round3(right / n);
    } else {
      // A tie is never silently broken (design §12): the card is contested and
      // agreement is the larger side over n — which, being a tie, is 0.5.
      consensus = 'contested';
      contested = true;
      agreement = round3(left / n);
    }
  }

  return { accept, reject, skip, a, b, n, consensus, agreement, contested };
}

/**
 * How many of `cardIds` are contested. Cards with no judgments are not
 * contested. Used by `get_status` so an owner can see disagreement building up
 * before results are pulled (design §8.4).
 */
export function contestedCount(
  mode: Mode,
  cardIds: ReadonlyArray<string>,
  judgments: ReadonlyArray<Pick<Judgment, 'card_id' | 'verdict'>>,
): number {
  const byCard = new Map<string, VerdictOnly[]>();
  for (const id of cardIds) byCard.set(id, []);
  for (const j of judgments) byCard.get(j.card_id)?.push({ verdict: j.verdict });

  let contested = 0;
  for (const list of byCard.values()) {
    if (summarizeCard(mode, list).contested) contested++;
  }
  return contested;
}
