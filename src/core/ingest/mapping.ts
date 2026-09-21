/**
 * Record -> card mapping for the `from` ingest path (design §8.6 — "adding a
 * new source later means adding an importer, not touching the model").
 *
 * A tool that already emits records (a JSON array, JSONL, or CSV) should not
 * need a jq script before its output can be reviewed. `map` says which field
 * is the card's text, which is its `ref` (§4 principle 6: `ref` is the
 * contract), and which fields ride along in `meta`.
 *
 * Pure: text in, `CardInput[]` out. Nothing here touches the filesystem; the
 * caller (infra/materialize.ts) reads the file and resolves any `src`.
 */
import type { CardInput, FieldMap, ItemInput, ItemMap, Mode } from '../model.js';
import { ValidationError } from '../model.js';

// ---------------------------------------------------------------------------
// Dot-paths
// ---------------------------------------------------------------------------

type Token = string | number;

const SEGMENT_RE = /^([^[\]]*)((?:\[-?\d+\])*)$/;
const INDEX_RE = /\[(-?\d+)\]/g;

/** `.a.b[0].c` -> ['a', 'b', 0, 'c']. A leading `.` is optional. */
function tokenize(spec: string): Token[] {
  const body = spec.startsWith('.') ? spec.slice(1) : spec;
  const tokens: Token[] = [];
  for (const segment of body.split('.')) {
    if (segment === '') continue;
    const m = SEGMENT_RE.exec(segment);
    if (m === null) {
      tokens.push(segment);
      continue;
    }
    const name = m[1] ?? '';
    if (name !== '') tokens.push(name);
    for (const idx of (m[2] ?? '').matchAll(INDEX_RE)) tokens.push(Number(idx[1]));
  }
  return tokens;
}

/**
 * Reads a dot-path out of a record: `meta.chain_id`, `turns[0].text`,
 * `messages[-1].content` (negative counts from the end). `undefined` when any
 * step is missing — a record that lacks a field is a normal event here, not an
 * error.
 */
export function getPath(record: unknown, path: string): unknown {
  let cur: unknown = record;
  for (const token of tokenize(path)) {
    if (cur === null || cur === undefined) return undefined;
    if (typeof token === 'number') {
      if (!Array.isArray(cur)) return undefined;
      const i = token < 0 ? cur.length + token : token;
      cur = i >= 0 && i < cur.length ? cur[i] : undefined;
      continue;
    }
    if (typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[token];
  }
  return cur;
}

/** A spec is a path when it starts with `.`; anything else is a template. */
export function isPath(spec: string): boolean {
  return spec.startsWith('.');
}

/** Values reach cards as text: strings as written, scalars stringified, objects as JSON. */
function stringifyValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

/**
 * `"{speaker}: {line}"` with every `{a.b}` / `{turns[0].text}` replaced.
 * `{{` and `}}` are literal braces; an unclosed `{` stays as written.
 */
export function renderTemplate(template: string, record: unknown): string {
  let out = '';
  for (let i = 0; i < template.length; i++) {
    const c = template[i];
    if (c === '{' && template[i + 1] === '{') {
      out += '{';
      i++;
      continue;
    }
    if (c === '}' && template[i + 1] === '}') {
      out += '}';
      i++;
      continue;
    }
    if (c === '{') {
      const end = template.indexOf('}', i + 1);
      if (end === -1) {
        out += c;
        continue;
      }
      out += stringifyValue(getPath(record, template.slice(i + 1, end)));
      i = end;
      continue;
    }
    out += c;
  }
  return out;
}

/** Path specs keep the raw value (so `meta` can hold a number); templates render. */
export function resolveSpec(spec: string, record: unknown): unknown {
  return isPath(spec) ? getPath(record, spec) : renderTemplate(spec, record);
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/** RFC 4180-ish rows: quoted fields may hold commas, newlines and doubled quotes. */
function csvRows(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  const endField = (): void => {
    row.push(field);
    field = '';
  };
  const endRow = (): void => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += c;
      }
      continue;
    }
    if (c === '"' && field === '') {
      quoted = true;
      continue;
    }
    if (c === ',') {
      endField();
      continue;
    }
    if (c === '\r') {
      if (src[i + 1] === '\n') i++;
      endRow();
      continue;
    }
    if (c === '\n') {
      endRow();
      continue;
    }
    field += c;
  }
  if (field !== '' || row.length > 0) endRow();

  // A trailing newline (or a blank line) is not a record.
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

/** Header row + data rows -> one record per row. An empty file yields no records. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows = csvRows(text);
  const header = rows.shift();
  if (header === undefined) return [];
  const names = header.map((h) => h.trim());
  return rows.map((row) => {
    const rec: Record<string, string> = {};
    names.forEach((name, i) => {
      if (name === '') return;
      rec[name] = row[i] ?? '';
    });
    return rec;
  });
}

// ---------------------------------------------------------------------------
// Picking the array out of a JSON document
// ---------------------------------------------------------------------------

function typeName(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return `a ${typeof value}`;
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The records inside a parsed JSON document: the array itself, the array at
 * `select`, or — when the object holds exactly one array — that one. Anything
 * ambiguous throws, naming the keys, because guessing wrong here silently
 * queues the wrong thing.
 */
export function selectArray(doc: unknown, select?: string): unknown[] {
  if (Array.isArray(doc)) return doc;
  if (!isRecordObject(doc)) {
    throw new ValidationError(`from: expected a JSON array or an object containing one, got ${typeName(doc)}`);
  }

  const keys = Object.keys(doc);
  if (select !== undefined && select !== '') {
    const picked = getPath(doc, select);
    if (!Array.isArray(picked)) {
      throw new ValidationError(
        `select: ${select} is not an array in this file (top-level keys: ${keys.join(', ')})`,
      );
    }
    return picked;
  }

  const arrays = keys.filter((k) => Array.isArray(doc[k]));
  if (arrays.length === 1) return doc[arrays[0] as string] as unknown[];
  if (arrays.length === 0) {
    throw new ValidationError(
      `from: no array at the top level of this file (keys: ${keys.join(', ')}) — pass select with a dot-path to the array`,
    );
  }
  throw new ValidationError(
    `from: several top-level arrays (${arrays.join(', ')}) — pass select to choose one (keys: ${keys.join(', ')})`,
  );
}

// ---------------------------------------------------------------------------
// Records -> cards
// ---------------------------------------------------------------------------

/** Fields the default map reads as the card's text, in order. */
const DEFAULT_TEXT_FIELDS = ['text', 'line', 'content'] as const;
/** Paths the default map reads as the card's ref, in order (chat records add the last two). */
const DEFAULT_REF_PATHS = ['.id', '.ref'] as const;
const CHAT_REF_PATHS = ['.metadata.pair_id', '.metadata.id'] as const;

type MissKind = 'skip' | 'ref' | 'item-ref' | 'prompt' | 'label';

interface Miss {
  kind: MissKind;
  field: string;
  spec: string;
  count: number;
}

/** Per-field tallies, so 300 records with a typo'd path produce one warning, not 300. */
class Misses {
  private readonly seen = new Map<string, Miss>();

  note(kind: MissKind, field: string, spec: string): void {
    const key = `${kind}|${field}|${spec}`;
    const hit = this.seen.get(key);
    if (hit === undefined) this.seen.set(key, { kind, field, spec, count: 1 });
    else hit.count++;
  }

  warnings(): string[] {
    return [...this.seen.values()].map((m) => {
      const n = m.count === 1 ? '1 record' : `${m.count} records`;
      switch (m.kind) {
        case 'skip':
          return `${m.field}: ${n} had no value at ${m.spec} and ${m.count === 1 ? 'was' : 'were'} skipped`;
        case 'ref':
          return `${m.field}: ${n} had no usable value at ${m.spec} and used the record index instead`;
        case 'item-ref':
          return `${m.field}: ${n} had no usable value at ${m.spec} and used the default item ref`;
        case 'prompt':
          return `${m.field}: ${n} had no value at ${m.spec} and use the queue's default prompt`;
        case 'label':
          return `${m.field}: ${n} had no value at ${m.spec} and show no label`;
      }
    });
  }
}

function omitKey(record: Record<string, unknown>, key: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) if (k !== key) out[k] = v;
  return out;
}

function chatMessages(record: Record<string, unknown>): unknown[] | undefined {
  const messages = record['messages'];
  return Array.isArray(messages) ? messages : undefined;
}

/** `{role,content}` turns as `ROLE: content`, one blank line apart. */
function renderChat(messages: unknown[]): string {
  return messages
    .map((m) => {
      if (!isRecordObject(m)) return stringifyValue(m);
      const role = stringifyValue(m['role']).toUpperCase();
      const content = stringifyValue(m['content']);
      return role === '' ? content : `${role}: ${content}`;
    })
    .join('\n\n');
}

/** A ref value is usable when it is a non-empty string or a number. */
function refValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value === '' ? undefined : value;
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  return undefined;
}

function defaultRef(record: unknown, index: number, chat: boolean): string {
  const paths = chat ? [...DEFAULT_REF_PATHS, ...CHAT_REF_PATHS] : DEFAULT_REF_PATHS;
  for (const p of paths) {
    const ref = refValue(getPath(record, p));
    if (ref !== undefined) return ref;
  }
  return String(index + 1);
}

/**
 * The map-free reading of a record (design §8.6: the universal path should
 * work with no configuration). Text is `text` / `line` / `content`, or the
 * rendered chat turns; everything else rides along in `meta`, so nothing the
 * extractor emitted is lost.
 */
function defaultBody(record: unknown, index: number): { text?: string; src?: string; meta: Record<string, unknown> } {
  if (!isRecordObject(record)) {
    throw new ValidationError(`record #${index + 1}: expected an object, got ${typeName(record)}`);
  }

  const chat = chatMessages(record);
  if (chat !== undefined) return { text: renderChat(chat), meta: omitKey(record, 'messages') };

  for (const field of DEFAULT_TEXT_FIELDS) {
    const value = record[field];
    if (typeof value === 'string') return { text: value, meta: omitKey(record, field) };
  }

  const src = record['src'];
  if (typeof src === 'string' && src !== '') return { src, meta: omitKey(record, 'src') };

  const keys = Object.keys(record);
  throw new ValidationError(
    `record #${index + 1}: no text found — give map.text (record keys: ${keys.length === 0 ? 'none' : keys.join(', ')})`,
  );
}

/** `meta.confidence` stores under `confidence`; `["*"]` copies the whole record. */
function metaKey(spec: string): string {
  const tokens = tokenize(spec);
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i];
    if (typeof token === 'string') return token;
  }
  return spec.replace(/^\./, '');
}

function collectMeta(record: unknown, specs: string[] | undefined): Record<string, unknown> | undefined {
  if (specs === undefined || specs.length === 0) return undefined;
  const meta: Record<string, unknown> = {};
  for (const spec of specs) {
    if (spec === '*' || spec === '.*' || spec === '.') {
      if (isRecordObject(record)) Object.assign(meta, record);
      continue;
    }
    const value = getPath(record, spec);
    if (value === undefined) continue;
    meta[metaKey(spec)] = value;
  }
  return meta;
}

/** A payload that resolves to nothing (or to whitespace) counts as absent. */
function resolvePayload(spec: string, record: unknown): string | undefined {
  const value = resolveSpec(spec, record);
  if (value === undefined || value === null) return undefined;
  const text = stringifyValue(value);
  return text.trim() === '' ? undefined : text;
}

function mapItem(
  record: unknown,
  spec: ItemMap,
  label: string,
  misses: Misses,
): ItemInput | undefined {
  const text = spec.text !== undefined ? resolvePayload(spec.text, record) : undefined;
  const src = spec.src !== undefined ? resolvePayload(spec.src, record) : undefined;
  if (text === undefined && src === undefined) {
    const field = spec.text !== undefined ? 'text' : 'src';
    misses.note('skip', `${label}.${field}`, spec.text ?? spec.src ?? '(none)');
    return undefined;
  }

  const item: ItemInput = {};
  if (spec.kind !== undefined) item.kind = spec.kind;
  if (text !== undefined) item.text = text;
  if (src !== undefined) item.src = src;
  if (spec.ref !== undefined) {
    const ref = refValue(resolveSpec(spec.ref, record));
    if (ref === undefined) misses.note('item-ref', `${label}.ref`, spec.ref);
    else item.ref = ref;
  }
  const meta = collectMeta(record, spec.meta);
  if (meta !== undefined) item.meta = meta;
  return item;
}

/**
 * How many item specs `map.items` must carry. `match` has no fixed number and
 * no way to say which side a spec is for, so records-to-match is out of scope:
 * a match card comes from a manifest, where sides are explicit (plan-modes §2.7).
 */
function expectedItemMaps(mode: Mode): number {
  return mode === 'pair' ? 2 : 1;
}

function mapOne(
  record: unknown,
  index: number,
  map: FieldMap,
  misses: Misses,
): CardInput | undefined {
  const card: CardInput = {};

  // ref — the contract (§4.6). An unusable one falls back to the record's
  // position rather than dropping the card.
  if (map.ref !== undefined) {
    const ref = refValue(resolveSpec(map.ref, record));
    if (ref === undefined) {
      misses.note('ref', 'ref', map.ref);
      card.ref = String(index + 1);
    } else {
      card.ref = ref;
    }
  } else {
    card.ref = defaultRef(record, index, isRecordObject(record) && chatMessages(record) !== undefined);
  }

  if (map.prompt !== undefined) {
    const prompt = resolvePayload(map.prompt, record);
    if (prompt === undefined) misses.note('prompt', 'prompt', map.prompt);
    else card.prompt = prompt;
  }

  if (map.label !== undefined) {
    const label = resolvePayload(map.label, record);
    if (label === undefined) misses.note('label', 'label', map.label);
    else card.label = label;
  }

  const meta = collectMeta(record, map.meta);
  if (meta !== undefined) card.meta = meta;

  if (map.items !== undefined) {
    const items: ItemInput[] = [];
    for (let i = 0; i < map.items.length; i++) {
      const item = mapItem(record, map.items[i] as ItemMap, `items[${i}]`, misses);
      if (item === undefined) return undefined;
      items.push(item);
    }
    card.items = items;
    return card;
  }

  if (map.text !== undefined || map.src !== undefined) {
    const text = map.text !== undefined ? resolvePayload(map.text, record) : undefined;
    const src = map.src !== undefined ? resolvePayload(map.src, record) : undefined;
    if (text === undefined && src === undefined) {
      const field = map.text !== undefined ? 'text' : 'src';
      misses.note('skip', field, map.text ?? map.src ?? '(none)');
      return undefined;
    }
    if (map.kind !== undefined) card.kind = map.kind;
    if (text !== undefined) card.text = text;
    if (src !== undefined) card.src = src;
    return card;
  }

  // A map that names only ref/prompt/meta still needs a body: read it the way
  // the default map would.
  const body = defaultBody(record, index);
  if (map.kind !== undefined) card.kind = map.kind;
  if (body.text !== undefined) card.text = body.text;
  if (body.src !== undefined) card.src = body.src;
  if (card.meta === undefined) card.meta = body.meta;
  return card;
}

/**
 * Records -> `CardInput[]`, ready for `normalizeCards`. Short form for a
 * single item, long form when `map.items` is given. Missing values on
 * individual records never throw: they are counted and reported once.
 */
export function mapRecords(
  records: unknown[],
  map: FieldMap | undefined,
  opts?: { mode?: Mode },
): { cards: CardInput[]; warnings: string[] } {
  const mode = opts?.mode ?? 'single';
  const explicit = map !== undefined && Object.keys(map).length > 0;

  if (mode === 'match') {
    throw new ValidationError(
      'match cards cannot be built from records: give a JSONL manifest whose items carry side: "left" / "right"',
    );
  }

  if (explicit && map?.items !== undefined) {
    const want = expectedItemMaps(mode);
    if (map.items.length !== want) {
      throw new ValidationError(
        `map.items: ${mode} mode needs exactly ${want} item map${want === 1 ? '' : 's'}, got ${map.items.length}`,
      );
    }
  }

  const misses = new Misses();
  const cards: CardInput[] = [];

  records.forEach((record, index) => {
    if (explicit && map !== undefined) {
      const card = mapOne(record, index, map, misses);
      if (card !== undefined) cards.push(card);
      return;
    }
    const body = defaultBody(record, index);
    const chat = isRecordObject(record) && chatMessages(record) !== undefined;
    const card: CardInput = { ref: defaultRef(record, index, chat), meta: body.meta };
    if (body.text !== undefined) card.text = body.text;
    if (body.src !== undefined) card.src = body.src;
    cards.push(card);
  });

  return { cards, warnings: misses.warnings() };
}
