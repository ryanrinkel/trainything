/**
 * Ingest materialisation: CardInput[] -> NewCard[] (design §8.6, §8.7).
 *
 * This is the only place ingest touches the world: globs and directories are
 * expanded, `http(s)://` sources are fetched, local files are copied into the
 * content-addressed blob store ("copy, don't reference", §8.7), and media is
 * probed. Everything about *shape* lives in core/ingest; everything about
 * *bytes* lives here.
 */
import { glob, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { BlobStore } from '../core/blobs.js';
import { newId, nowIso } from '../core/ids.js';
import type {
  AddCardsRequest,
  CardInput,
  Mode,
  NewCard,
  NewItem,
  ItemKind,
} from '../core/model.js';
import { ValidationError } from '../core/model.js';
import type { Store } from '../core/store.js';
import { blobSha, isBlobSrc, isHttpSrc, normalizeCards, type NormalizedItem } from '../core/ingest/inline.js';
import { parseManifest } from '../core/ingest/manifest.js';
import { mapRecords, parseCsv, selectArray } from '../core/ingest/mapping.js';
import { limitCards, sortCards } from '../core/ingest/order.js';
import { cardsFromPaths, kindForPath, mimeForPath, DEFAULT_MIME } from '../core/ingest/paths.js';
import { LARGE_ITEM_BYTES, probeImage, probeMedia } from './probe.js';

const SIDECAR_NAME = 'items.jsonl';
const GLOB_CHARS = /[*?[]/;

type BlobMetaStore = Pick<Store, 'putBlobMeta' | 'getBlobMeta'>;

// ---------------------------------------------------------------------------
// Path expansion
// ---------------------------------------------------------------------------

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]');
  return new RegExp(`^${escaped}$`);
}

/** Minimal `*` / `?` matcher for the last path segment, used only if `fs.glob` is unavailable. */
async function globFallback(pattern: string): Promise<string[]> {
  const dir = path.dirname(pattern);
  const base = path.basename(pattern);
  if (GLOB_CHARS.test(dir)) {
    throw new ValidationError(`glob patterns are only supported in the last path segment: ${pattern}`);
  }
  const re = globToRegExp(base);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter((e) => e.isFile() && re.test(e.name)).map((e) => path.join(dir, e.name));
}

async function expandGlob(pattern: string): Promise<string[]> {
  if (typeof glob !== 'function') return (await globFallback(pattern)).sort();
  const out: string[] = [];
  for await (const match of glob(pattern)) {
    const p = typeof match === 'string' ? match : String(match);
    const s = await stat(p).catch(() => undefined);
    if (s?.isFile()) out.push(path.resolve(p));
  }
  return out.sort();
}

/** Regular files directly inside `dir`, sorted; dotfiles and the sidecar are not cards. */
async function expandDir(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && !e.name.startsWith('.') && e.name !== SIDECAR_NAME)
    .map((e) => e.name)
    .sort()
    .map((name) => path.join(dir, name));
}

/** What `add <dir>` would pick up, by kind, for the wizard to describe before it asks. */
export interface FolderScan {
  counts: Partial<Record<ItemKind, number>>;
  total: number;
  sidecar: boolean;
}

export async function scanFolder(dir: string): Promise<FolderScan> {
  const files = await expandDir(dir).catch(() => [] as string[]);
  const counts: Partial<Record<ItemKind, number>> = {};
  for (const file of files) {
    const kind = kindForPath(file);
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  const sidecar = await stat(path.join(dir, SIDECAR_NAME))
    .then((s) => s.isFile())
    .catch(() => false);
  return { counts, total: files.length, sidecar };
}

/**
 * Absolute, deduplicated, first-seen order. Globs are sorted within their
 * entry; a directory expands to its (non-recursive) files; a plain path that
 * does not exist is an error, because a typo'd path should not silently add
 * zero cards.
 */
export async function expandPaths(paths: string[], cwd: string): Promise<string[]> {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (p: string): void => {
    if (seen.has(p)) return;
    seen.add(p);
    out.push(p);
  };

  for (const entry of paths) {
    const abs = path.resolve(cwd, entry);
    if (GLOB_CHARS.test(entry)) {
      for (const match of await expandGlob(abs)) push(match);
      continue;
    }
    const s = await stat(abs).catch(() => undefined);
    if (s === undefined) throw new ValidationError(`path not found: ${abs}`);
    if (s.isDirectory()) {
      for (const file of await expandDir(abs)) push(file);
    } else {
      push(abs);
    }
  }

  return out;
}

/**
 * Design §8.6: "If an `items.jsonl` sits alongside, it's used as a manifest
 * for those files." Looks in every directory the expanded paths touch.
 */
export async function loadSidecars(paths: string[]): Promise<CardInput[] | undefined> {
  const dirs: string[] = [];
  const seen = new Set<string>();
  for (const p of paths) {
    const dir = path.dirname(p);
    if (seen.has(dir)) continue;
    seen.add(dir);
    dirs.push(dir);
  }

  let found = false;
  const lines: CardInput[] = [];
  for (const dir of dirs) {
    const sidecar = path.join(dir, SIDECAR_NAME);
    const text = await readFile(sidecar, 'utf8').catch(() => undefined);
    if (text === undefined) continue;
    found = true;
    lines.push(...parseManifest(text, { filename: sidecar }));
  }

  return found ? lines : undefined;
}

// ---------------------------------------------------------------------------
// Materialisation
// ---------------------------------------------------------------------------

interface Ctx {
  baseDir: string;
  blobs: BlobStore;
  store: BlobMetaStore;
  fetchImpl: typeof fetch;
  warnings: string[];
}

function emptyItem(item: NormalizedItem): NewItem {
  return {
    id: newId('i'),
    kind: item.kind,
    ref: item.ref,
    side: item.side,
    meta: item.meta,
    blob_sha: null,
    text: null,
    mime: null,
    width: null,
    height: null,
    duration_ms: null,
  };
}

function megabytes(bytes: number): string {
  return String(Math.round((bytes / (1024 * 1024)) * 10) / 10);
}

/** Design §14 q3: size is a warning, not a refusal. */
function warnIfLarge(ctx: Ctx, ref: string, bytes: number): void {
  if (bytes > LARGE_ITEM_BYTES) {
    ctx.warnings.push(`${ref}: ${megabytes(bytes)} MB exceeds 20 MB; will be slow over a tunnel`);
  }
}

async function recordBlob(ctx: Ctx, sha256: string, mime: string, bytes: number): Promise<void> {
  const existing = await ctx.store.getBlobMeta(sha256);
  if (existing !== undefined) return;
  await ctx.store.putBlobMeta({ sha256, mime, bytes, created_at: nowIso() });
}

/** Local path for a stored blob, when the store has one (hosted stores do not). */
function blobPath(ctx: Ctx, sha256: string): string | undefined {
  try {
    return ctx.blobs.localPath(sha256);
  } catch {
    return undefined;
  }
}

async function attachProbes(
  ctx: Ctx,
  out: NewItem,
  bytes: () => Promise<Uint8Array>,
  mediaPath: string | undefined,
): Promise<void> {
  if (out.kind === 'image') {
    const size = probeImage(await bytes());
    if (size !== null) {
      out.width = size.width;
      out.height = size.height;
    }
    return;
  }
  if ((out.kind === 'audio' || out.kind === 'video') && mediaPath !== undefined) {
    const { duration_ms } = await probeMedia(mediaPath, out.kind);
    out.duration_ms = duration_ms;
  }
}

function decodeText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

async function fromHttp(ctx: Ctx, item: NormalizedItem, out: NewItem, url: string): Promise<void> {
  let res: Response;
  try {
    res = await ctx.fetchImpl(url);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new ValidationError(`fetch failed for ${url}: ${reason}`);
  }
  if (!res.ok) throw new ValidationError(`fetch failed for ${url}: HTTP ${res.status}`);

  const bytes = new Uint8Array(await res.arrayBuffer());
  if (out.kind === 'text') {
    out.text = decodeText(bytes);
    out.mime = 'text/plain';
    return;
  }

  const header = res.headers.get('content-type');
  const mime = header !== null && header.trim() !== '' ? (header.split(';')[0] ?? '').trim() : mimeForPath(url);
  const { sha256, bytes: size } = await ctx.blobs.put(bytes);
  await recordBlob(ctx, sha256, mime, size);
  out.blob_sha = sha256;
  out.mime = mime === '' ? mimeForPath(url) : mime;
  warnIfLarge(ctx, item.ref, size);
  await attachProbes(ctx, out, async () => bytes, blobPath(ctx, sha256));
}

async function fromBlobRef(ctx: Ctx, item: NormalizedItem, out: NewItem, src: string): Promise<void> {
  const sha = blobSha(src);
  if (!(await ctx.blobs.has(sha))) throw new ValidationError(`blob not found: ${sha}`);

  const meta = await ctx.store.getBlobMeta(sha);
  const size = meta?.bytes ?? (await ctx.blobs.size(sha)) ?? 0;
  const mime = meta?.mime ?? DEFAULT_MIME;
  if (meta === undefined) await recordBlob(ctx, sha, mime, size);

  out.blob_sha = sha;
  out.mime = mime;
  warnIfLarge(ctx, item.ref, size);
  await attachProbes(ctx, out, () => ctx.blobs.read(sha), blobPath(ctx, sha));
}

async function fromLocalFile(ctx: Ctx, item: NormalizedItem, out: NewItem, src: string): Promise<void> {
  const abs = path.resolve(ctx.baseDir, src);
  const s = await stat(abs).catch(() => undefined);
  if (s === undefined || !s.isFile()) throw new ValidationError(`file not found: ${abs}`);

  if (out.kind === 'text') {
    out.text = await readFile(abs, 'utf8');
    out.mime = 'text/plain';
    return;
  }

  const mime = mimeForPath(abs);
  const { sha256, bytes: size } = await ctx.blobs.putFile(abs);
  await recordBlob(ctx, sha256, mime, size);
  out.blob_sha = sha256;
  out.mime = mime;
  warnIfLarge(ctx, item.ref, size);
  await attachProbes(ctx, out, async () => new Uint8Array(await readFile(abs)), abs);
}

async function materializeItem(ctx: Ctx, item: NormalizedItem): Promise<NewItem> {
  const out = emptyItem(item);

  // Inline text needs nothing from the world.
  if (item.kind === 'text' && item.text !== null) {
    out.text = item.text;
    out.mime = 'text/plain';
    return out;
  }

  const src = item.src;
  if (src === null) throw new ValidationError(`${item.ref}: item has no src`);

  if (isHttpSrc(src)) await fromHttp(ctx, item, out, src);
  else if (isBlobSrc(src)) await fromBlobRef(ctx, item, out, src);
  else await fromLocalFile(ctx, item, out, src);

  return out;
}

/**
 * Normalise, then fetch/copy/probe. Positions are assigned by the store when
 * the cards are appended, so nothing here knows about them.
 */
export async function materialize(args: {
  inputs: CardInput[];
  baseDir: string;
  mode: Mode;
  startIndex: number;
  blobs: BlobStore;
  store: BlobMetaStore;
  fetchImpl?: typeof fetch;
}): Promise<{ cards: NewCard[]; warnings: string[] }> {
  const { cards: normalized, warnings } = normalizeCards(args.inputs, {
    mode: args.mode,
    startIndex: args.startIndex,
  });

  const ctx: Ctx = {
    baseDir: args.baseDir,
    blobs: args.blobs,
    store: args.store,
    fetchImpl: args.fetchImpl ?? globalThis.fetch,
    warnings,
  };

  const cards: NewCard[] = [];
  for (const card of normalized) {
    const items: NewItem[] = [];
    for (const item of card.items) items.push(await materializeItem(ctx, item));
    cards.push({
      id: newId('c'),
      ref: card.ref,
      prompt: card.prompt,
      label: card.label,
      options: card.options,
      meta: card.meta,
      items,
    });
  }

  return { cards, warnings };
}

// ---------------------------------------------------------------------------
// `from`: any JSON array / JSONL / CSV file (design §8.6)
// ---------------------------------------------------------------------------

/** One JSON value per line. Blank lines are skipped; a bad line names itself. */
function parseJsonLines(text: string, filename: string): unknown[] {
  const records: unknown[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    if (raw.trim() === '') continue;
    try {
      records.push(JSON.parse(raw));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new ValidationError(`${filename}:${i + 1}: ${reason}`);
    }
  }
  return records;
}

function parseJsonDoc(text: string, filename: string, select?: string): unknown[] {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new ValidationError(`${filename}: ${reason}`);
  }
  return selectArray(doc, select);
}

/**
 * Extension picks the parser; an unknown extension tries JSON, then JSONL,
 * before giving up — an extractor that writes `pairs.out` should still work.
 */
export function parseRecords(text: string, filename: string, select?: string): unknown[] {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.jsonl' || ext === '.ndjson') return parseJsonLines(text, filename);
  if (ext === '.csv') return parseCsv(text);
  if (ext === '.json') return parseJsonDoc(text, filename, select);

  try {
    return selectArray(JSON.parse(text), select);
  } catch (err) {
    // A valid JSON document that is not an array is the caller's problem, not
    // a parser guess gone wrong.
    if (err instanceof ValidationError) throw err;
  }
  try {
    return parseJsonLines(text, filename);
  } catch {
    throw new ValidationError(`from: cannot parse ${filename} — expected a JSON array, JSONL, or CSV file`);
  }
}

/**
 * The `POST /api/queues/:id/cards` body (design §11.3) in one call: pick the
 * ingest path, resolve it against the caller's cwd, order and thin the cards,
 * materialise.
 */
export async function ingestRequest(args: {
  req: AddCardsRequest;
  mode: Mode;
  startIndex: number;
  blobs: BlobStore;
  store: BlobMetaStore;
  serverCwd: string;
  fetchImpl?: typeof fetch;
}): Promise<{ cards: NewCard[]; warnings: string[] }> {
  const { req } = args;
  const given = [req.paths, req.manifest, req.cards, req.from].filter((v) => v !== undefined);
  if (given.length !== 1) {
    throw new ValidationError(
      'add cards: give exactly one of paths, manifest, or cards — or from, for a JSON array / JSONL / CSV file',
    );
  }

  const cwd = req.cwd ?? args.serverCwd;
  const warnings: string[] = [];
  let inputs: CardInput[];
  let baseDir: string;

  if (req.paths !== undefined) {
    const expanded = await expandPaths(req.paths, cwd);
    const sidecar = await loadSidecars(expanded);
    const built = cardsFromPaths(expanded, sidecar);
    warnings.push(...built.warnings);
    inputs = built.cards;
    baseDir = cwd; // expanded paths are absolute; baseDir only matters for sidecar-relative srcs
  } else if (req.manifest !== undefined) {
    const abs = path.resolve(cwd, req.manifest);
    const text = await readFile(abs, 'utf8').catch(() => undefined);
    if (text === undefined) throw new ValidationError(`manifest not found: ${abs}`);
    inputs = parseManifest(text, { filename: abs });
    baseDir = path.dirname(abs);
  } else if (req.from !== undefined) {
    const abs = path.resolve(cwd, req.from);
    const text = await readFile(abs, 'utf8').catch(() => undefined);
    if (text === undefined) throw new ValidationError(`from: file not found: ${abs}`);
    const records = parseRecords(text, abs, req.select);
    const mapped = mapRecords(records, req.map, { mode: args.mode });
    warnings.push(...mapped.warnings);
    inputs = mapped.cards;
    // Same rule as a manifest: relative srcs belong to the file that named them.
    baseDir = path.dirname(abs);
  } else {
    inputs = req.cards ?? [];
    baseDir = cwd;
  }

  if (req.from === undefined) {
    if (req.map !== undefined) warnings.push('map applies to `from` only and was ignored');
    if (req.select !== undefined) warnings.push('select applies to `from` only and was ignored');
  }

  // sort / limit / sample apply to every source, before anything is fetched.
  inputs = sortCards(inputs, req.sort);
  const thinned = limitCards(inputs, {
    ...(req.limit !== undefined ? { limit: req.limit } : {}),
    ...(req.sample !== undefined ? { sample: req.sample } : {}),
    random: Math.random,
  });
  if (thinned.dropped > 0) warnings.push(`dropped ${thinned.dropped} cards (limit/sample)`);
  inputs = thinned.cards;

  const result = await materialize({
    inputs,
    baseDir,
    mode: args.mode,
    startIndex: args.startIndex,
    blobs: args.blobs,
    store: args.store,
    ...(args.fetchImpl !== undefined ? { fetchImpl: args.fetchImpl } : {}),
  });

  return { cards: result.cards, warnings: [...warnings, ...result.warnings] };
}
