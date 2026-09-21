/**
 * The settings form's state, and the patch it produces (plan §12 D2).
 *
 * `PATCH /api/queues/:handle` changes only the fields it is sent, and `null`
 * clears a nullable one (`QueuePatchSchema`), so the form has to know exactly
 * what the owner touched. That comparison is the whole of this file, kept out
 * of the component so it can be tested without a DOM: sending a field that did
 * not change is how a queue loses an intro nobody meant to clear.
 *
 * Everything in the form is a string, because that is what an `<input>` gives
 * back; the parsing happens here, once.
 */
import { usesOptions } from '../../core/model.js';
import type { Completion, Feedback, Identity, Mode, Option, Order, Queue, QueuePatch } from '../../core/model.js';

export interface SettingsForm {
  title: string;
  slug: string;
  intro: string;
  prompt: string;
  feedback: Feedback;
  identity: Identity;
  /** blank means no per-reviewer target */
  target: string;
  /** blank means no minimum */
  minReviews: string;
  /** `<input type="datetime-local">` value; blank means no deadline */
  deadline: string;
  mode: Mode;
  order: Order;
  /** choose / select only: the answer list, edited in place */
  options: Option[];
}

/** Local wall time in, ISO with an offset out (format.fromLocalInput). */
export type DeadlineEncoder = (value: string) => string | null;

export function formFromQueue(queue: Queue, encodeLocal: (iso: string | null) => string): SettingsForm {
  return {
    title: queue.title,
    slug: queue.share_token ?? '',
    intro: queue.intro ?? '',
    prompt: queue.prompt ?? '',
    feedback: queue.feedback,
    identity: queue.identity,
    target: queue.target === null ? '' : String(queue.target),
    minReviews:
      queue.completion.min_reviews_per_card === undefined
        ? ''
        : String(queue.completion.min_reviews_per_card),
    deadline: encodeLocal(queue.completion.deadline ?? null),
    mode: queue.mode,
    order: queue.order,
    options: queue.options ?? [],
  };
}

export function sameForm(a: SettingsForm, b: SettingsForm): boolean {
  return (
    a.title === b.title &&
    a.slug === b.slug &&
    a.intro === b.intro &&
    a.prompt === b.prompt &&
    a.feedback === b.feedback &&
    a.identity === b.identity &&
    a.target === b.target &&
    a.minReviews === b.minReviews &&
    a.deadline === b.deadline &&
    a.mode === b.mode &&
    a.order === b.order &&
    sameOptions(a.options, b.options)
  );
}

/** Field by field: a relabelled option is a change, a reordered list is too. */
export function sameOptions(a: readonly Option[], b: readonly Option[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((option, i) => {
    const other = b[i];
    return (
      other !== undefined &&
      option.id === other.id &&
      option.label === other.label &&
      (option.hint ?? '') === (other.hint ?? '')
    );
  });
}

function positiveInt(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

/**
 * Only what changed. `mode` and `order` are included when they differ, and the
 * server answers 409 if the queue already has cards — the form disables them
 * in that case, so the 409 is a backstop, not the normal path.
 */
export function buildPatch(
  form: SettingsForm,
  queue: Queue,
  encodeDeadline: DeadlineEncoder,
): QueuePatch {
  const patch: QueuePatch = {};

  const title = form.title.trim();
  if (title !== '' && title !== queue.title) patch.title = title;

  const slug = form.slug.trim();
  if (slug !== '' && slug !== (queue.share_token ?? '')) patch.slug = slug;

  const intro = form.intro.trim() === '' ? null : form.intro;
  if (intro !== queue.intro) patch.intro = intro;

  const prompt = form.prompt.trim() === '' ? null : form.prompt.trim();
  if (prompt !== queue.prompt) patch.prompt = prompt;

  if (form.feedback !== queue.feedback) patch.feedback = form.feedback;
  if (form.identity !== queue.identity) patch.identity = form.identity;
  if (form.mode !== queue.mode) patch.mode = form.mode;
  if (form.order !== queue.order) patch.order = form.order;

  // The list only travels for a mode that has one, and only when it changed:
  // sending it unchanged would be a no-op the server still has to check
  // against every stored verdict.
  if (usesOptions(form.mode) && form.options.length >= 2 && !sameOptions(form.options, queue.options ?? [])) {
    patch.options = form.options.map((option) => {
      const hint = (option.hint ?? '').trim();
      return hint === '' ? { id: option.id, label: option.label.trim() } : { id: option.id, label: option.label.trim(), hint };
    });
  }

  const target = positiveInt(form.target);
  if (target !== queue.target) patch.target = target;

  const completion: Completion = {};
  const minReviews = positiveInt(form.minReviews);
  if (minReviews !== null) completion.min_reviews_per_card = minReviews;
  const deadline = encodeDeadline(form.deadline);
  if (deadline !== null) completion.deadline = deadline;
  if (!sameCompletion(completion, queue.completion)) patch.completion = completion;

  return patch;
}

/** Two completion rules are the same when both keys agree, missing included. */
export function sameCompletion(a: Completion, b: Completion): boolean {
  if (a.min_reviews_per_card !== b.min_reviews_per_card) return false;
  const left = a.deadline === undefined ? null : Date.parse(a.deadline);
  const right = b.deadline === undefined ? null : Date.parse(b.deadline);
  return left === right;
}

/** Nothing to send: the Save button has nothing to do. */
export function isEmptyPatch(patch: QueuePatch): boolean {
  return Object.keys(patch).length === 0;
}
