/**
 * Link names (design §8, §11.4). A slug is a *chosen* share token: it is the
 * path of the review link (`/r/jarvis-visualizer`) and the queue's handle in
 * every CLI command and MCP tool. Derived from the title unless the owner
 * names one, or asks for `random` — the unguessable 128-bit token.
 *
 * A slug is guessable by design. What protects a shared queue is the random
 * tunnel hostname in front of it (and, locally, the loopback bind); a stable
 * hostname would make the slug the whole secret, which is why `random` stays
 * one word away.
 */
import { ConflictError, ValidationError } from './model.js';

export const SLUG_MIN = 3;
export const SLUG_MAX = 40;
/** Ask for the random token instead of a name. Reserved: never a slug itself. */
export const RANDOM_SLUG = 'random';
/** What a title too short to name a link falls back to ("Q1" → "queue", then "queue-2"…). */
const FALLBACK = 'queue';
const VALID = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** Lowercase, accents stripped, every run of anything else → one dash, trimmed to fit. */
export function normalizeSlug(text: string): string {
  let s = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s.length > SLUG_MAX) s = s.slice(0, SLUG_MAX).replace(/-+$/, '');
  return s;
}

export function isValidSlug(s: string): boolean {
  return s !== RANDOM_SLUG && s.length >= SLUG_MIN && s.length <= SLUG_MAX && VALID.test(s);
}

/** The slug a title suggests. Never empty, never too short. */
export function slugify(title: string): string {
  const s = normalizeSlug(title);
  return s.length < SLUG_MIN ? FALLBACK : s;
}

/** `batch-07-sprites` → `batch-07-sprites-2`, trimmed so the suffix always fits. */
export function withSuffix(base: string, n: number): string {
  const tail = `-${n}`;
  return `${base.slice(0, SLUG_MAX - tail.length).replace(/-+$/, '')}${tail}`;
}

/**
 * An explicit link name, as the owner typed it, made valid or refused.
 * "Jarvis Visualizer" is fine ("jarvis-visualizer"); "ab" and "!!" are not.
 */
export function explicitSlug(input: string): string {
  const s = normalizeSlug(input);
  if (!isValidSlug(s)) {
    throw new ValidationError(
      `link name must be ${SLUG_MIN}–${SLUG_MAX} letters, digits or dashes (got ${JSON.stringify(input)})`,
    );
  }
  return s;
}

/**
 * The share token for a queue. `slug` given: the owner chose it, so it must
 * be free — no silent suffix (ConflictError). `random`: a fresh token.
 * Omitted: derived from the title and suffixed -2, -3… until free.
 */
export async function chooseShareToken(opts: {
  slug?: string | undefined;
  title: string;
  taken: (token: string) => Promise<boolean>;
  mint: () => string;
}): Promise<string> {
  if (opts.slug !== undefined) {
    if (opts.slug.trim().toLowerCase() === RANDOM_SLUG) return opts.mint();
    const chosen = explicitSlug(opts.slug);
    if (await opts.taken(chosen)) throw new ConflictError(`link name already taken: ${chosen}`);
    return chosen;
  }
  const base = slugify(opts.title);
  if (!(await opts.taken(base))) return base;
  for (let n = 2; ; n++) {
    const candidate = withSuffix(base, n);
    if (!(await opts.taken(candidate))) return candidate;
  }
}
