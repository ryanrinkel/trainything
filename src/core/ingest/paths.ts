/**
 * Folder / paths ingest (design §8.6, "Folder / paths").
 *
 * Pure: extension tables and the path -> CardInput mapping, plus the
 * `items.jsonl` sidecar overlay. Nothing here touches the filesystem; the
 * caller (infra/materialize.ts) expands globs and directories first.
 */
import path from 'node:path';
import type { CardInput, ItemKind } from '../model.js';

const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg'] as const;
const TEXT_EXTS = ['txt', 'md', 'markdown', 'text', 'rst'] as const;
const AUDIO_EXTS = ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'flac', 'aac', 'opus'] as const;
const VIDEO_EXTS = ['mp4', 'webm', 'mov', 'm4v', 'mkv'] as const;

const KIND_BY_EXT: ReadonlyMap<string, ItemKind> = new Map<string, ItemKind>([
  ...IMAGE_EXTS.map((e) => [e, 'image'] as const),
  ...TEXT_EXTS.map((e) => [e, 'text'] as const),
  ...AUDIO_EXTS.map((e) => [e, 'audio'] as const),
  ...VIDEO_EXTS.map((e) => [e, 'video'] as const),
]);

const MIME_BY_EXT: ReadonlyMap<string, string> = new Map<string, string>([
  // image
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['bmp', 'image/bmp'],
  ['avif', 'image/avif'],
  ['svg', 'image/svg+xml'],
  // text kinds all serve as text/plain
  ...TEXT_EXTS.map((e) => [e, 'text/plain'] as const),
  // audio
  ['mp3', 'audio/mpeg'],
  ['wav', 'audio/wav'],
  ['ogg', 'audio/ogg'],
  ['oga', 'audio/ogg'],
  ['m4a', 'audio/mp4'],
  ['flac', 'audio/flac'],
  ['aac', 'audio/aac'],
  ['opus', 'audio/opus'],
  // video
  ['mp4', 'video/mp4'],
  ['webm', 'video/webm'],
  ['mov', 'video/quicktime'],
  ['m4v', 'video/x-m4v'],
  ['mkv', 'video/x-matroska'],
  // not a kind of their own, but worth naming
  ['json', 'application/json'],
  ['pdf', 'application/pdf'],
]);

export const DEFAULT_MIME = 'application/octet-stream';

/** Strips a URL query/fragment so extension lookups work on `http(s)://` srcs too. */
function bare(p: string): string {
  const cut = p.search(/[?#]/);
  return cut === -1 ? p : p.slice(0, cut);
}

function extOf(p: string): string {
  return path.extname(bare(p)).replace(/^\./, '').toLowerCase();
}

/**
 * Filename component of a local path or an `http(s)://` URL — the default
 * item `ref` (design §4 principle 6: the caller's ref wins, this is only the
 * fallback when they gave none).
 */
export function srcBasename(src: string): string {
  const name = path.basename(bare(src));
  return name === '' ? src : name;
}

export function kindForPath(p: string): ItemKind {
  return KIND_BY_EXT.get(extOf(p)) ?? 'file';
}

export function mimeForPath(p: string): string {
  return MIME_BY_EXT.get(extOf(p)) ?? DEFAULT_MIME;
}

/** Key a sidecar line is matched on: `basename(src)` and/or `ref`. */
function sidecarKeys(line: CardInput): string[] {
  const keys: string[] = [];
  if (line.src !== undefined) keys.push(srcBasename(line.src));
  if (line.ref !== undefined) keys.push(line.ref);
  return keys;
}

function sidecarLabel(line: CardInput, index: number): string {
  return line.ref ?? line.src ?? `#${index + 1}`;
}

/**
 * One card per path, in the given order. A sidecar (`items.jsonl` next to the
 * files) overrides prompt/label/ref/meta/kind, or replaces the card body entirely
 * when it carries long-form `items`.
 */
export function cardsFromPaths(
  paths: string[],
  sidecar?: CardInput[],
): { cards: CardInput[]; warnings: string[] } {
  const warnings: string[] = [];
  const lines = sidecar ?? [];

  // basename/ref -> first sidecar line claiming it
  const byKey = new Map<string, number>();
  lines.forEach((line, i) => {
    for (const key of sidecarKeys(line)) if (!byKey.has(key)) byKey.set(key, i);
  });

  const matched = new Set<number>();
  const cards: CardInput[] = paths.map((p) => {
    const base = path.basename(p);
    const index = byKey.get(base);
    const line = index === undefined ? undefined : lines[index];
    if (index !== undefined) matched.add(index);

    if (line === undefined) {
      return { ref: base, src: p, kind: kindForPath(p) };
    }

    const card: CardInput = {
      ref: line.ref ?? base,
      ...(line.prompt !== undefined ? { prompt: line.prompt } : {}),
      ...(line.label !== undefined ? { label: line.label } : {}),
      ...(line.meta !== undefined ? { meta: line.meta } : {}),
    };
    if (line.items !== undefined) {
      // Long form wins wholesale; relative item srcs stay as written and are
      // resolved by the materialiser.
      return { ...card, items: line.items };
    }
    return { ...card, src: p, kind: line.kind ?? kindForPath(p) };
  });

  lines.forEach((line, i) => {
    if (!matched.has(i)) warnings.push(`sidecar entry ${sidecarLabel(line, i)} matched no file`);
  });

  return { cards, warnings };
}
