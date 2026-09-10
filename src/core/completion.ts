/**
 * Completion: is this queue done? (design §8.8 "Completion semantics".)
 *
 * A queue is done when *any* of: the owner closed it, the deadline has passed,
 * or `min_reviews_per_card` is met for every card. With neither threshold set
 * a queue is done only when closed.
 *
 * Pure: the clock is an argument.
 */
import type { DoneReason, Queue, QueueCounts } from './model.js';

export interface CompletionState {
  done: boolean;
  reason: DoneReason | null;
}

/**
 * Precedence is closed > deadline > min_reviews. It only matters for the
 * reported reason — any one of them makes the queue done.
 */
export function completionState(
  queue: Pick<Queue, 'status' | 'completion'>,
  counts: Pick<QueueCounts, 'cards' | 'min_per_card'>,
  now: Date,
): CompletionState {
  if (queue.status === 'closed') return { done: true, reason: 'closed' };

  const { deadline, min_reviews_per_card } = queue.completion;

  if (deadline !== undefined) {
    const at = Date.parse(deadline);
    if (!Number.isNaN(at) && at <= now.getTime()) return { done: true, reason: 'deadline' };
  }

  // An empty queue is never "done" by coverage: `min_per_card` is 0 for zero
  // cards, which would otherwise satisfy any threshold vacuously.
  if (min_reviews_per_card !== undefined && counts.cards > 0 && counts.min_per_card >= min_reviews_per_card) {
    return { done: true, reason: 'min_reviews' };
  }

  return { done: false, reason: null };
}
