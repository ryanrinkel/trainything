/**
 * Dropped files -> cards (plan §12 D2, "Add cards by drag-and-drop").
 *
 * The CLI's `add` takes paths and a manifest; the dashboard takes the same two
 * things off a drop, which is why the mapping is spelled out here and tested,
 * away from the component that does the uploading:
 *
 *   - a `.jsonl` in the batch is a manifest and defines the cards. Every `src`
 *     in it whose basename matches a file dropped alongside is rewritten to
 *     the `blob:<sha256>` of that upload, so "drop the folder and its
 *     items.jsonl" works. Other `src` values are left alone: the server
 *     resolves those against its own cwd and answers 400 naming the path.
 *   - without a manifest each file becomes a one-item card. `.txt` / `.md` /
 *     `text/*` are read inline (no blob); everything else is uploaded and
 *     typed by MIME, falling back to the extension.
 *   - pair mode needs two items per card, which a plain file drop cannot
 *     express: those are refused with a sentence saying what to drop instead.
 *
 * Sizes follow the CLI: a warning at 20 MiB ("large over a tunnel") and a
 * refusal at the server's own 200 MB blob limit, named so the number is not a
 * mystery.
 */
import type { CardInput, ItemInput, ItemKind, Mode } from '../../core/model.js';
import { bytes as humanBytes } from './format.js';

/** Warned about before upload: slow over a tunnel, fine locally. */
export const LARGE_FILE_BYTES = 20 * 1024 * 1024;
/** `MAX_BLOB_BYTES` in the server's blob route; refused before the request. */
export const MAX_BLOB_BYTES = 200 * 1024 * 1024;

/** The parts of a `File` this module needs, so tests need no DOM. */
export interface DroppedFile {
  name: string;
  size: number;
  type: string;
}

export interface DropPlan<T extends DroppedFile = DroppedFile> {
  /** `.jsonl` manifests, in drop order */
  manifests: T[];
  /** read inline as text cards (empty when a manifest is present) */
  texts: T[];
  /** uploaded to /api/blobs */
  uploads: T[];
  /** shown before anything is sent */
  warnings: string[];
  /** refusals: nothing is sent while this is non-empty */
  errors: string[];
}

function extension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot).toLowerCase();
}

/** `photos/cat.png` and `C:\photos\cat.png` both name `cat.png`. */
export function basename(src: string): string {
  const cut = Math.max(src.lastIndexOf('/'), src.lastIndexOf('\\'));
  return cut === -1 ? src : src.slice(cut + 1);
}

const EXTENSION_KINDS: Record<string, ItemKind> = {
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.avif': 'image',
  '.bmp': 'image',
  '.svg': 'image',
  '.mp3': 'audio',
  '.wav': 'audio',
  '.ogg': 'audio',
  '.flac': 'audio',
  '.m4a': 'audio',
  '.aac': 'audio',
  '.mp4': 'video',
  '.webm': 'video',
  '.mov': 'video',
  '.mkv': 'video',
  '.m4v': 'video',
  '.txt': 'text',
  '.md': 'text',
};

/** MIME first, extension second, `file` last — the same order as the CLI. */
export function kindFor(file: DroppedFile): ItemKind {
  const mime = file.type.toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('text/')) return 'text';
  return EXTENSION_KINDS[extension(file.name)] ?? 'file';
}

export function isManifest(file: DroppedFile): boolean {
  return extension(file.name) === '.jsonl';
}

/** Read into the card instead of uploaded: short text is not a blob. */
export function isInlineText(file: DroppedFile): boolean {
  return kindFor(file) === 'text';
}

/**
 * Sort a drop into manifests, inline text and uploads, and say what is wrong
 * with it. With a manifest in the batch every other file is an upload, because
 * the manifest may point at any of them (including a `.txt`).
 */
export function planDrop<T extends DroppedFile>(files: T[], mode: Mode): DropPlan<T> {
  const manifests = files.filter(isManifest);
  const rest = files.filter((file) => !isManifest(file));
  const hasManifest = manifests.length > 0;

  const texts = hasManifest ? [] : rest.filter(isInlineText);
  const uploads = hasManifest ? rest : rest.filter((file) => !isInlineText(file));

  const warnings: string[] = [];
  const errors: string[] = [];

  if (files.length === 0) errors.push('No files in that drop.');

  for (const file of files) {
    if (file.size > MAX_BLOB_BYTES) {
      errors.push(
        `${file.name} is ${humanBytes(file.size)}. The upload limit is ${humanBytes(MAX_BLOB_BYTES)}.`,
      );
    } else if (file.size >= LARGE_FILE_BYTES) {
      warnings.push(`${file.name} is ${humanBytes(file.size)}, which is large over a tunnel.`);
    }
  }

  if (mode === 'pair' && !hasManifest && rest.length > 0) {
    errors.push('Pair queues take a manifest with two items per card. Drop a .jsonl with the files.');
  }

  return { manifests, texts, uploads, warnings, errors };
}

/** One card per uploaded file: `{ ref, kind, src: 'blob:<sha256>' }`. */
export function cardsFromUploads(uploads: Array<{ file: DroppedFile; sha256: string }>): CardInput[] {
  return uploads.map(({ file, sha256 }) => ({
    ref: file.name,
    kind: kindFor(file),
    src: `blob:${sha256}`,
  }));
}

/** One card per inline text file: the contents travel in the card. */
export function cardsFromTexts(texts: Array<{ file: DroppedFile; text: string }>): CardInput[] {
  return texts.map(({ file, text }) => ({ ref: file.name, kind: 'text' as const, text }));
}

/**
 * Point a manifest's `src` values at the blobs just uploaded, matching on
 * basename. A `src` with no match in this batch is left untouched — it may
 * well be a path that exists on the server, and if it is not the server says
 * so by name.
 */
export function rewriteSources(cards: CardInput[], shaByName: Map<string, string>): CardInput[] {
  const rewriteOne = <T extends { src?: string | undefined }>(input: T): T => {
    if (input.src === undefined || input.src.startsWith('blob:')) return input;
    const sha = shaByName.get(basename(input.src));
    return sha === undefined ? input : { ...input, src: `blob:${sha}` };
  };

  return cards.map((card) => {
    const next: CardInput = rewriteOne(card);
    if (next.items === undefined) return next;
    return { ...next, items: next.items.map((item: ItemInput) => rewriteOne(item)) };
  });
}
