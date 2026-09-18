/**
 * Card normalisation (design §8.6, "Inline via API/MCP"; §6 card/item model).
 *
 * Every ingest path — folder, manifest, inline `cards[]` — funnels through
 * here, so short form vs long form, kind inference, ref defaults and the
 * mode arity check are decided exactly once. Still pure: `src` values are
 * whatever the caller wrote; infra/materialize.ts resolves and fetches them.
 */
import type { CardInput, ItemInput, ItemKind, Mode } from '../model.js';
import { ValidationError } from '../model.js';
import { kindForPath, srcBasename } from './paths.js';

export interface NormalizedItem {
  kind: ItemKind;
  ref: string;
  meta: Record<string, unknown>;
  src: string | null;
  text: string | null;
}

export interface NormalizedCard {
  ref: string;
  prompt: string | null;
  label: string | null;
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

function expectedItems(mode: Mode): number {
  return mode === 'pair' ? 2 : 1;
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

  if (hasShort && hasLong) {
    throw new ValidationError(`${label}: has both short-form fields and items[] — use one or the other`);
  }
  if (!hasShort && !hasLong) {
    throw new ValidationError(`${label}: empty card — needs kind/src/text or items[]`);
  }

  const inputs: ItemInput[] = hasLong ? (input.items ?? []) : [shortFormItem(input)];

  const want = expectedItems(opts.mode);
  if (inputs.length !== want) {
    throw new ValidationError(
      `${label}: ${opts.mode} mode needs exactly ${want} item${want === 1 ? '' : 's'}, got ${inputs.length}`,
    );
  }

  // Pass 1: kind, payload validation, and any ref that does not depend on the
  // card's ref.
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

    const ref = item.ref ?? (src !== null ? refForSrc(src) : null);
    return { kind, ref, meta: item.meta ?? {}, src, text };
  });

  // Card ref: the first item's ref when that item names a source, else a
  // positional fallback that is stable across the request.
  const first = partial[0];
  const cardRef =
    input.ref ??
    (first !== undefined && first.src !== null && first.ref !== null
      ? first.ref
      : `card-${opts.startIndex + index + 1}`);

  // Pass 2: inline-text items inherit the card's ref.
  const items: NormalizedItem[] = partial.map((p, i) => ({
    kind: p.kind,
    ref: p.ref ?? (partial.length === 1 ? cardRef : `${cardRef}:${i + 1}`),
    meta: p.meta,
    src: p.src,
    text: p.text,
  }));

  const prompt = input.prompt !== undefined && input.prompt.trim() !== '' ? input.prompt : null;
  const shown = input.label !== undefined && input.label.trim() !== '' ? input.label.trim() : null;

  return { ref: cardRef, prompt, label: shown, meta: input.meta ?? {}, items };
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
