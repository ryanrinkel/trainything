/**
 * Pure flag parsing for the CLI's ingest surface (design §8.5, §8.6).
 *
 * `add` grew a second dimension: as well as *where* the cards come from
 * (`paths`, `--manifest`, `--stdin`, `--from`) there is now *how a record
 * becomes a card* (`--text`, `--ref`, `--meta`, …) and *which cards are worth
 * a human* (`--sort`, `--limit`, `--sample`). None of that needs a server, a
 * filesystem or a client, so it lives here where it can be tested as a
 * function: strings in, `FieldMap` / `SortSpec[]` out.
 *
 * A SPEC is exactly what `FieldMapSchema` documents: a value starting with `.`
 * is a dot-path into the record (`.line`, `.meta.chain_id`, `.turns[0].text`),
 * anything else is a template whose `{a.b}` placeholders are filled in.
 */
import { ITEM_KINDS, type FieldMap, type ItemKind, type ItemMap, type SortSpec } from '../core/model.js';

// ---------------------------------------------------------------------------
// --sort
// ---------------------------------------------------------------------------

/**
 * `meta.confidence:asc,ref:desc` -> two sort specs, applied in that order.
 * `path` alone means ascending. The path is a dot-path into the *produced
 * card* (`ref`, `prompt`, `text`, `meta.confidence`), not into the record.
 */
export function parseSortSpec(value: string): SortSpec[] {
  const specs: SortSpec[] = [];
  for (const part of value.split(',')) {
    const raw = part.trim();
    if (raw === '') {
      throw new Error(`invalid --sort: "${value}" has an empty key (want path[:asc|desc], comma separated)`);
    }
    const colon = raw.lastIndexOf(':');
    if (colon === -1) {
      specs.push({ by: raw, order: 'asc' });
      continue;
    }
    const by = raw.slice(0, colon).trim();
    const order = raw.slice(colon + 1).trim().toLowerCase();
    if (by === '') throw new Error(`invalid --sort: "${raw}" has no key before the colon`);
    if (order !== 'asc' && order !== 'desc') {
      throw new Error(`invalid --sort: "${raw}" — order must be asc or desc, got "${order}"`);
    }
    specs.push({ by, order });
  }
  if (specs.length === 0) throw new Error(`invalid --sort: "${value}" names no key`);
  return specs;
}

// ---------------------------------------------------------------------------
// --limit / --sample / --target / --min-reviews
// ---------------------------------------------------------------------------

/** A positive integer or a one-line error naming the flag that was wrong. */
export function parseCount(value: string, flag: string): number {
  const n = Number.parseInt(value, 10);
  if (!Number.isInteger(n) || n < 1 || String(n) !== value.trim()) {
    throw new Error(`invalid ${flag}: ${value} (want a positive whole number)`);
  }
  return n;
}

// ---------------------------------------------------------------------------
// --text / --ref / --meta / --a / --b …
// ---------------------------------------------------------------------------

/**
 * A shell cannot put a real newline inside an argument, so `\n`, `\t`, `\r`
 * and `\\` in a template spec mean what they look like:
 * `--text "{context}\n\n>> {line}"` gets the blank line the author drew.
 * Paths (`.line`) never contain escapes, so this only ever touches templates.
 */
export function unescapeSpec(spec: string): string {
  return spec.replace(/\\([nrt\\])/g, (_, ch: string) =>
    ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : '\\',
  );
}

/** `confidence,needs_review` -> `['.confidence', '.needs_review']`; `*` -> `['*']`. */
export function parseMetaSpec(value: string): string[] {
  const raw = value.trim();
  if (raw === '*' || raw === 'all') return ['*'];
  const specs: string[] = [];
  for (const part of raw.split(',')) {
    const field = part.trim();
    if (field === '') continue;
    if (field === '*') {
      specs.push('*');
      continue;
    }
    specs.push(field.startsWith('.') ? field : `.${field}`);
  }
  if (specs.length === 0) throw new Error(`invalid --meta: "${value}" names no field (want a,b,c or *)`);
  return specs;
}

function parseKind(value: string): ItemKind {
  if (!(ITEM_KINDS as readonly string[]).includes(value)) {
    throw new Error(`invalid --kind: ${value} (want one of ${ITEM_KINDS.join(', ')})`);
  }
  return value as ItemKind;
}

/** The `map`-shaped flags, exactly as citty hands them over. */
export interface MapFlags {
  text?: string | undefined;
  src?: string | undefined;
  ref?: string | undefined;
  prompt?: string | undefined;
  label?: string | undefined;
  kind?: string | undefined;
  meta?: string | undefined;
  /** pair mode: side A / side B, as text specs … */
  a?: string | undefined;
  b?: string | undefined;
  /** … or as src specs */
  aSrc?: string | undefined;
  bSrc?: string | undefined;
}

function itemMap(text: string | undefined, src: string | undefined, kind: ItemKind | undefined): ItemMap | undefined {
  const item: ItemMap = {};
  if (kind !== undefined) item.kind = kind;
  if (text !== undefined && text !== '') item.text = unescapeSpec(text);
  if (src !== undefined && src !== '') item.src = unescapeSpec(src);
  return item.text === undefined && item.src === undefined ? undefined : item;
}

/**
 * Only the flags that were actually given appear in the map — an empty map
 * means "use the default rules" (`.id`/`.ref` for the ref, `text`/`line`/
 * `content` or chat `messages` for the body), so it comes back `undefined`
 * rather than as `{}`.
 */
export function buildFieldMap(flags: MapFlags): FieldMap | undefined {
  const map: FieldMap = {};
  const kind = flags.kind !== undefined && flags.kind !== '' ? parseKind(flags.kind) : undefined;

  const a = itemMap(flags.a, flags.aSrc, kind);
  const b = itemMap(flags.b, flags.bSrc, kind);
  if (a !== undefined || b !== undefined) {
    if (a === undefined || b === undefined) {
      throw new Error('pair mode needs both sides: give --a and --b (or --a-src and --b-src)');
    }
    map.items = [a, b];
  } else if (kind !== undefined) {
    map.kind = kind;
  }

  if (flags.text !== undefined && flags.text !== '') map.text = unescapeSpec(flags.text);
  if (flags.src !== undefined && flags.src !== '') map.src = unescapeSpec(flags.src);
  if (map.items !== undefined && (map.text !== undefined || map.src !== undefined)) {
    throw new Error('give either one body (--text/--src) or two sides (--a/--b), not both');
  }
  if (flags.ref !== undefined && flags.ref !== '') map.ref = unescapeSpec(flags.ref);
  if (flags.prompt !== undefined && flags.prompt !== '') map.prompt = unescapeSpec(flags.prompt);
  if (flags.label !== undefined && flags.label !== '') map.label = unescapeSpec(flags.label);
  if (flags.meta !== undefined && flags.meta !== '') map.meta = parseMetaSpec(flags.meta);

  return Object.keys(map).length === 0 ? undefined : map;
}
