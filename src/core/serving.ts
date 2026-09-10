/**
 * Serving decisions: what the reviewer gets next, and whether a submitted
 * judgment is legal (design §7.2, §8.8).
 *
 * The store picks *which* card (coverage vs fixed ordering, once-per-reviewer);
 * this module decides whether to serve at all, and validates what comes back.
 *
 * Pure: no store, no clock, no I/O.
 */
import { completionState } from './completion.js';
import {
  PAIR_VERDICTS,
  SINGLE_VERDICTS,
  ValidationError,
  type CardWithItems,
  type DoneReason,
  type JudgeRequest,
  type Mode,
  type Queue,
  type QueueCounts,
  type Verdict,
} from './model.js';

export type NextDecision =
  | { kind: 'done'; reason: DoneReason }
  | { kind: 'serve'; card: CardWithItems };

/** single: accept | reject | skip.  pair: a | b | skip. */
export function allowedVerdicts(mode: Mode): readonly Verdict[] {
  return mode === 'pair' ? PAIR_VERDICTS : SINGLE_VERDICTS;
}

/**
 * Completion beats exhaustion: a queue that hit its deadline reports
 * `deadline`, not `seen_all`, even to a reviewer who has more cards left.
 * `candidate` is the store's next unjudged card for this reviewer, or
 * undefined when they have seen everything.
 */
export function nextDecision(args: {
  queue: Queue;
  counts: QueueCounts;
  now: Date;
  candidate: CardWithItems | undefined;
}): NextDecision {
  const state = completionState(args.queue, args.counts, args.now);
  if (state.done && state.reason !== null) return { kind: 'done', reason: state.reason };
  if (args.candidate === undefined) return { kind: 'done', reason: 'seen_all' };
  return { kind: 'serve', card: args.candidate };
}

/**
 * Normalises a judgment request against the queue's mode and `feedback`
 * setting, or throws ValidationError.
 *
 * - `off` drops any note that was sent.
 * - `optional` / `on_reject` trim; an empty note becomes null (design §7.2:
 *   an `on_reject` note "can be submitted empty").
 * - `required` means *every* judgment carries a note — skips included.
 */
export function validateJudgment(
  queue: Pick<Queue, 'mode' | 'feedback' | 'status'>,
  req: JudgeRequest,
): { verdict: Verdict; note: string | null } {
  if (queue.status === 'closed') {
    throw new ValidationError('queue is closed');
  }

  const allowed = allowedVerdicts(queue.mode);
  if (!allowed.includes(req.verdict)) {
    throw new ValidationError(
      `verdict "${req.verdict}" is not valid in ${queue.mode} mode (expected ${allowed.join(' | ')})`,
      { verdict: req.verdict, mode: queue.mode, allowed },
    );
  }

  if (queue.feedback === 'off') return { verdict: req.verdict, note: null };

  const note = (req.note ?? '').trim();
  if (queue.feedback === 'required' && note === '') {
    throw new ValidationError('a note is required for every judgment in this queue');
  }

  return { verdict: req.verdict, note: note === '' ? null : note };
}
