/**
 * Card normalisation (design §8.6, "Inline via API/MCP"; §6 card/item model).
 *
 * Every ingest path — folder, manifest, inline `cards[]` — funnels through
 * here, so short form vs long form, kind inference, ref defaults and the
 * mode arity check are decided exactly once. Still pure: `src` values are
 * whatever the caller wrote; infra/materialize.ts resolves and fetches them.
 */
import type { CardInput, ItemInput, ItemKind, Mode, Option, Side } from '../model.js';
import { MAX_ITEMS_PER_SIDE, ValidationError, assertUniqueOptionIds, usesOptions } from '../model.js';
import { PAIR_SEP } from '../consensus.js';
import { kindForPath, srcBasename } from './paths.js';

export interface NormalizedItem {
  kind: ItemKind;
  ref: string;
  /** match: which column; null in every other mode */
  side: Side | null;
  meta: Record<string, unknown>;
  src: string | null;
  text: string | null;
}

export interface NormalizedCard {
  ref: string;
  prompt: string | null;
  label: string | null;
  /** choose / select: this card's own answer list, or null to use the queue's */
  options: Option[] | null;
  meta: Record<string, unknown>;
  items: NormalizedItem[];
}

export const BLOB_SRC_PREFIX = 'blob:';

export function isBlobSrc(src: string): boolean {
  return src.startsWith(BLOB_SRC_PREFIX);
}

export function blobSha(src: string): string {
  return src.slice(BLOB_SRC_PREFIX.length);
}

export function isHttpSrc(src: string): boolean {
  return /^https?:\/\//i.test(src);
}

/** kind when the caller did not say: text payload > src extension > error. */
function inferKind(item: ItemInput, where: string): ItemKind {
  if (item.kind !== undefined) return item.kind;
  if (item.text !== undefined) return 'text';
  if (item.src !== undefined) return isBlobSrc(item.src) ? 'file' : kindForPath(item.src);
  throw new ValidationError(`${where}: cannot infer kind — give kind, src, or text`);
}

/** Default ref for an item that has a src (`ref` is the contract, §4.6). */
function refForSrc(src: string): string {
  return isBlobSrc(src) ? blobSha(src) : srcBasename(src);
}

function cardLabel(input: CardInput, index: number): string {
  return input.ref !== undefined ? `card ${input.ref}` : `card #${index + 1}`;
}

/**
 * How many items a card carries. `match` is the one mode with no fixed number:
 * 1–6 on each side, checked separately so the error can say which side is
 * wrong (plan-modes §2.2).
 */
function expectedItems(mode: Mode): number | null {
  if (mode === 'pair') return 2;
  if (mode === 'match') return null;
  return 1;
}

/**
 * match arity and sides. Both sides are required — a card with only targets is
 * nothing to do — and six per side is the ceiling a 400 px phone can show.
 */
function checkMatchSides(inputs: ItemInput[], label: string): void {
  const counts = { left: 0, right: 0 };
  inputs.forEach((item, i) => {
    if (item.side === undefined) {
      throw new ValidationError(`${label} item #${i + 1}: match cards need side: "left" or "right" on every item`);
    }
    counts[item.side]++;
  });
  for (const side of ['left', 'right'] as const) {
    if (counts[side] === 0) throw new ValidationError(`${label}: match cards need at least one ${side} item`);
    if (counts[side] > MAX_ITEMS_PER_SIDE) {
      throw new ValidationError(
        `${label}: ${counts[side]} items on the ${side} — at most ${MAX_ITEMS_PER_SIDE} per side`,
      );
    }
  }
}

/** Short form is one item with its fields hoisted to the card. */
function shortFormItem(input: CardInput): ItemInput {
  const item: ItemInput = {};
  if (input.kind !== undefined) item.kind = input.kind;
  if (input.src !== undefined) item.src = input.src;
  if (input.text !== undefined) item.text = input.text;
  return item;
}

function normalizeCard(input: CardInput, index: number, opts: { mode: Mode; startIndex: number }): NormalizedCard {
  const label = cardLabel(input, index);
  const hasShort = input.kind !== undefined || input.src !== undefined || input.text !== undefined;
  const hasLong = input.items !== undefined;
  const isMatch = opts.mode === 'match';

  if (hasShort && hasLong) {
    throw new ValidationError(`${label}: has both short-form fields and items[] — use one or the other`);
  }
  if (!hasShort && !hasLong) {
    throw new ValidationError(`${label}: empty card — needs kind/src/text or items[]`);
  }

  // The answer list is a choose/select idea; anywhere else it would be a
  // silently ignored field on data someone meant to be judged.
  let options: Option[] | null = null;
  if (input.options !== undefined) {
    if (!usesOptions(opts.mode)) {
      throw new ValidationError(`${label}: options apply to choose and select mode only, not ${opts.mode}`);
    }
    assertUniqueOptionIds(input.options, label);
    options = input.options;
  }

  const inputs: ItemInput[] = hasLong ? (input.items ?? []) : [shortFormItem(input)];

  if (isMatch) {
    checkMatchSides(inputs, label);
  } else {
    inputs.forEach((item, i) => {
      if (item.side !== undefined) {
        throw new ValidationError(`${label} item #${i + 1}: side applies to match mode only, not ${opts.mode}`);
      }
    });
    const want = expectedItems(opts.mode) ?? 1;
    if (inputs.length !== want) {
      throw new ValidationError(
        `${label}: ${opts.mode} mode needs exactly ${want} item${want === 1 ? '' : 's'}, got ${inputs.length}`,
      );
    }
  }

  // Pass 1: kind, payload validation, and any ref that does not depend on the
  // card's ref. A match item's ref is never guessed from its src: `left-1`,
  // `right-2` are what a verdict names, and two lines from the same file would
  // otherwise collide.
  const partial = inputs.map((item, i) => {
    const where = `${label} item #${i + 1}`;
    const kind = inferKind(item, where);
    const src = item.src ?? null;
    const text = item.text ?? null;

    if (kind === 'text') {
      if (text === null && src === null) throw new ValidationError(`${where}: text item needs text or src`);
    } else if (src === null) {
      throw new ValidationError(`${where}: ${kind} item needs src`);
    }

    const ref = item.ref ?? (isMatch || src === null ? null : refForSrc(src));
    return { kind, ref, side: item.side ?? null, meta: item.meta ?? {}, src, text };
  });

  // Card ref: the first item's ref when that item names a source, else a
  // positional fallback that is stable across the request.
  const first = partial[0];
  const cardRef =
    input.ref ??
    (first !== undefined && first.src !== null && first.ref !== null
      ? first.ref
      : `card-${opts.startIndex + index + 1}`);

  // Pass 2: inline-text items inherit the card's ref; match items fall back to
  // their position within their own side.
  const perSide = { left: 0, right: 0 };
  const items: NormalizedItem[] = partial.map((p, i) => {
    let ref = p.ref;
    if (ref === null && p.side !== null) {
      perSide[p.side]++;
      ref = `${p.side}-${perSide[p.side]}`;
    } else if (p.side !== null) {
      perSide[p.side]++;
    }
    return {
      kind: p.kind,
      ref: ref ?? (partial.length === 1 ? cardRef : `${cardRef}:${i + 1}`),
      side: p.side,
      meta: p.meta,
      src: p.src,
      text: p.text,
    };
  });

  if (isMatch) checkMatchRefs(items, label);

  const prompt = input.prompt !== undefined && input.prompt.trim() !== '' ? input.prompt : null;
  const shown = input.label !== undefined && input.label.trim() !== '' ? input.label.trim() : null;

  return { ref: cardRef, prompt, label: shown, options, meta: input.meta ?? {}, items };
}

/**
 * A match verdict is `[left ref, right ref]`, and results count pairs under a
 * `"left>right"` key — so refs must be unique across the whole card and must
 * not contain the separator.
 */
function checkMatchRefs(items: NormalizedItem[], label: string): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (item.ref.includes(PAIR_SEP)) {
      throw new ValidationError(`${label}: match item ref "${item.ref}" cannot contain "${PAIR_SEP}"`);
    }
    if (seen.has(item.ref)) throw new ValidationError(`${label}: duplicate item ref "${item.ref}" on a match card`);
    seen.add(item.ref);
  }
}

/**
 * CardInput[] -> NormalizedCard[]. `startIndex` is the number of cards
 * already in the queue, so positional fallback refs (`card-13`) keep counting
 * across successive `add` calls.
 */
export function normalizeCards(
  inputs: CardInput[],
  opts: { mode: Mode; startIndex: number },
): { cards: NormalizedCard[]; warnings: string[] } {
  const warnings: string[] = [];
  const cards = inputs.map((input, i) => normalizeCard(input, i, opts));
  return { cards, warnings };
}
