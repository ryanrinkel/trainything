/**
 * Serving decisions: what the reviewer gets next, and whether a submitted
 * judgment is legal (design §7.2, §8.8; plan-modes §2.3).
 *
 * The store picks *which* card (coverage vs fixed ordering, once-per-reviewer);
 * this module decides whether to serve at all, and validates what comes back.
 *
 * Validating a verdict is one function for all five modes, on purpose: it is
 * the only place that knows what a verdict may say, so a new mode cannot be
 * half-added.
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
  type Item,
  type JudgeRequest,
  type Mode,
  type Option,
  type Queue,
  type QueueCounts,
  type Verdict,
} from './model.js';

export type NextDecision =
  | { kind: 'done'; reason: DoneReason }
  | { kind: 'serve'; card: CardWithItems };

/**
 * The closed modes' fixed verdicts: single is accept | reject | skip, pair is
 * a | b | skip. `null` for choose, select and match, whose legal verdicts are
 * the card's own options or items rather than a constant.
 */
export function allowedVerdicts(mode: Mode): readonly string[] | null {
  if (mode === 'single') return SINGLE_VERDICTS;
  if (mode === 'pair') return PAIR_VERDICTS;
  return null;
}

/** What validation needs from the card the verdict is about. */
export interface JudgedCard {
  options: Option[] | null;
  items: ReadonlyArray<Pick<Item, 'ref' | 'side'>>;
}

/**
 * The answer list in force for one card: its own when it brought one, else the
 * queue's (plan-modes §2.1).
 */
export function resolveOptions(
  queue: Pick<Queue, 'options'>,
  card?: Pick<JudgedCard, 'options'> | null,
): Option[] | null {
  return card?.options ?? queue.options ?? null;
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

function listIds(options: readonly Option[]): string {
  return options.map((o) => o.id).join(' | ');
}

/** choose: exactly one id from the list in force. */
function validateChoose(verdict: Verdict, options: Option[] | null): Verdict {
  if (typeof verdict !== 'string') {
    throw new ValidationError('choose mode takes one option id, not a list');
  }
  if (options === null || options.length === 0) {
    throw new ValidationError('this card has no options to choose from');
  }
  if (!options.some((o) => o.id === verdict)) {
    throw new ValidationError(`"${verdict}" is not one of this card's options (expected ${listIds(options)})`, {
      verdict,
      allowed: options.map((o) => o.id),
    });
  }
  return verdict;
}

/** select: any subset of the list in force, each id at most once. `[]` is "none of these". */
function validateSelect(verdict: Verdict, options: Option[] | null): Verdict {
  if (!Array.isArray(verdict)) {
    throw new ValidationError('select mode takes a list of option ids (send [] for "none of these")');
  }
  if (options === null || options.length === 0) {
    throw new ValidationError('this card has no options to select from');
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const entry of verdict) {
    if (typeof entry !== 'string') {
      throw new ValidationError('select mode takes option ids, not pairs');
    }
    if (seen.has(entry)) throw new ValidationError(`"${entry}" appears twice in the same verdict`);
    if (!options.some((o) => o.id === entry)) {
      throw new ValidationError(`"${entry}" is not one of this card's options (expected ${listIds(options)})`, {
        verdict: entry,
        allowed: options.map((o) => o.id),
      });
    }
    seen.add(entry);
    ids.push(entry);
  }
  return ids;
}

/**
 * match: pairs over this card's own items, sides respected. A left item is
 * placed at most once; a right item may serve several, so "which of these four
 * lines did Hook say" works. `[]` is "nothing placed".
 */
function validateMatch(verdict: Verdict, card: JudgedCard | undefined): Verdict {
  if (!Array.isArray(verdict)) {
    throw new ValidationError('match mode takes a list of [left, right] pairs (send [] for none)');
  }
  const items = card?.items ?? [];
  const left = new Set(items.filter((i) => i.side === 'left').map((i) => i.ref));
  const right = new Set(items.filter((i) => i.side === 'right').map((i) => i.ref));

  const pairs: Array<[string, string]> = [];
  const placed = new Set<string>();
  for (const entry of verdict) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      throw new ValidationError('match mode takes [left, right] pairs');
    }
    const [l, r] = entry as [unknown, unknown];
    if (typeof l !== 'string' || typeof r !== 'string') {
      throw new ValidationError('match mode takes [left, right] pairs of item refs');
    }
    if (!left.has(l)) {
      throw new ValidationError(
        right.has(l)
          ? `"${l}" is on the right of this card and cannot be placed`
          : `"${l}" is not an item on this card`,
        { verdict: l },
      );
    }
    if (!right.has(r)) {
      throw new ValidationError(
        left.has(r) ? `"${r}" is on the left of this card and cannot be a target` : `"${r}" is not an item on this card`,
        { verdict: r },
      );
    }
    if (placed.has(l)) throw new ValidationError(`"${l}" is placed twice in the same verdict`);
    placed.add(l);
    pairs.push([l, r]);
  }
  return pairs;
}

/**
 * Normalises a judgment request against the queue's mode and `feedback`
 * setting, or throws ValidationError.
 *
 * Modes
 * -----
 *   single   accept | reject | skip
 *   pair     a | b | skip
 *   choose   skip, or one id from the card's options
 *   select   skip, or distinct ids from the card's options ([] allowed)
 *   match    skip, or [left, right] pairs over the card's items ([] allowed)
 *
 * Feedback
 * --------
 * - `off` drops any note that was sent.
 * - `optional` / `on_reject` trim; an empty note becomes null (design §7.2:
 *   an `on_reject` note "can be submitted empty").
 * - `required` means *every* judgment carries a note — skips included.
 *
 * `on_reject` has no reject to hang on outside single mode, so it reads as
 * `optional` there (plan-modes §2.8).
 */
export function validateJudgment(
  queue: Pick<Queue, 'mode' | 'feedback' | 'status'> & Partial<Pick<Queue, 'options'>>,
  req: JudgeRequest,
  card?: JudgedCard,
): { verdict: Verdict; note: string | null } {
  if (queue.status === 'closed') {
    throw new ValidationError('queue is closed');
  }

  let verdict: Verdict;
  if (req.verdict === 'skip') {
    // Every mode's abstention, and never an option id: `skip` is reserved.
    verdict = 'skip';
  } else {
    const options = resolveOptions({ options: queue.options ?? null }, card);
    switch (queue.mode) {
      case 'single':
      case 'pair': {
        const allowed = allowedVerdicts(queue.mode) ?? [];
        if (typeof req.verdict !== 'string' || !allowed.includes(req.verdict)) {
          throw new ValidationError(
            `verdict "${JSON.stringify(req.verdict)}" is not valid in ${queue.mode} mode (expected ${allowed.join(' | ')})`,
            { verdict: req.verdict, mode: queue.mode, allowed },
          );
        }
        verdict = req.verdict;
        break;
      }
      case 'choose':
        verdict = validateChoose(req.verdict, options);
        break;
      case 'select':
        verdict = validateSelect(req.verdict, options);
        break;
      case 'match':
        verdict = validateMatch(req.verdict, card);
        break;
      default: {
        const unreachable: never = queue.mode;
        throw new ValidationError(`unknown mode ${String(unreachable)}`);
      }
    }
  }

  if (queue.feedback === 'off') return { verdict, note: null };

  const note = (req.note ?? '').trim();
  if (queue.feedback === 'required' && note === '') {
    throw new ValidationError('a note is required for every judgment in this queue');
  }

  return { verdict, note: note === '' ? null : note };
}
