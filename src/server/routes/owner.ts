/**
 * Owner routes (design §11.3). Mounted at `/api`; bearer auth is applied in
 * app.ts so this file never re-checks it.
 *
 * Everything here is owner-facing: create a queue, add cards to it, watch it
 * fill up, share it, edit it, close and reopen it, read the results. The
 * reviewer surface lives in ./reviewer.ts and is the only thing a tunnel is
 * allowed to reach. The dashboard (plan §12) is a fourth client over exactly
 * these routes, which is why the settings PATCH lives here and not beside the
 * page that drives it.
 */
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { completionState } from '../../core/completion.js';
import { contestedCount } from '../../core/consensus.js';
import { newId, newShareToken } from '../../core/ids.js';
import { DEFAULT_MIME } from '../../core/ingest/paths.js';
import { chooseShareToken } from '../../core/slug.js';
import {
  AddCardsRequestSchema,
  ConflictError,
  QueueConfigSchema,
  QueuePatchSchema,
  RESULT_FORMATS,
  ValidationError,
  NotFoundError,
  assertUniqueOptionIds,
  usesOptions,
  type AddCardsResponse,
  type CardWithItems,
  type CreateQueueResponse,
  type Item,
  type Mode,
  type NewCard,
  type Option,
  type PatchQueueResponse,
  type Queue,
  type QueueListEntry,
  type QueueStatusResponse,
  type QueueUpdate,
  type ReopenResponse,
  type ResultFormat,
  type ShareResponse,
  ShareRequestSchema,
} from '../../core/model.js';
import { buildResults, renderResults } from '../../core/results/index.js';
import { ingestRequest } from '../../infra/materialize.js';
import type { AppDeps } from '../deps.js';
import { zipStream, zipTooLarge, type ZipEntry } from '../zip.js';

/** Design §11.3 `POST /api/blobs`; a quick tunnel makes anything larger useless anyway. */
const MAX_BLOB_BYTES = 200 * 1024 * 1024;

/**
 * Extension for a blob written next to `results.json`. The mime is what the
 * ingest recorded, so it is the most reliable signal; the item's ref (usually
 * the original filename) is the fallback; an extension-less blob is fine.
 */
const EXT_BY_MIME: ReadonlyMap<string, string> = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/gif', '.gif'],
  ['image/webp', '.webp'],
  ['image/bmp', '.bmp'],
  ['image/avif', '.avif'],
  ['image/svg+xml', '.svg'],
  ['text/plain', '.txt'],
  ['text/markdown', '.md'],
  ['audio/mpeg', '.mp3'],
  ['audio/wav', '.wav'],
  ['audio/ogg', '.ogg'],
  ['audio/mp4', '.m4a'],
  ['audio/flac', '.flac'],
  ['audio/aac', '.aac'],
  ['audio/opus', '.opus'],
  ['video/mp4', '.mp4'],
  ['video/webm', '.webm'],
  ['video/quicktime', '.mov'],
  ['application/json', '.json'],
  ['application/pdf', '.pdf'],
]);

function extForItem(item: Pick<Item, 'mime' | 'ref'>): string {
  const byMime = item.mime === null ? undefined : EXT_BY_MIME.get(item.mime.split(';')[0]?.trim() ?? '');
  if (byMime !== undefined) return byMime;
  return path.extname(item.ref).toLowerCase();
}

/** `blobs/<sha><ext>` — the layout `--out` writes and design §10.1 documents. */
function relativeBlobPath(item: Pick<Item, 'mime' | 'ref' | 'blob_sha'>): string | null {
  if (item.blob_sha === null) return null;
  return `blobs/${item.blob_sha}${extForItem(item)}`;
}

/**
 * `jarvis-visualizer-labels.jsonl` — the name a downloaded file should have,
 * since the link name is the queue's handle everywhere else. Filtered because
 * the result lands inside a quoted header value.
 */
function attachmentName(q: Pick<Queue, 'id' | 'share_token'>, filename: string): string {
  return `${(q.share_token ?? q.id).replace(/[^A-Za-z0-9._-]+/g, '-')}-${filename}`;
}

/** Same origin, new path: `https://x.trycloudflare.com/r/<old>` → `…/r/<new>`. */
function withReviewPath(url: string, token: string): string {
  try {
    const parsed = new URL(url);
    parsed.pathname = `/r/${token}`;
    return parsed.toString();
  } catch {
    return url;
  }
}

function truthy(value: string | undefined): boolean {
  if (value === undefined) return false;
  const v = value.toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === '';
}

async function readJson(c: Context): Promise<unknown> {
  const raw = await c.req.text();
  if (raw.trim() === '') return {};
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new ValidationError(`invalid JSON body: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * The answer list is meaningless outside choose and select, and ambiguous with
 * duplicate ids — both are the caller's mistake, said at the door (plan-modes §2.1).
 */
function checkOptions(options: Option[] | undefined, mode: Mode): void {
  if (options === undefined) return;
  if (!usesOptions(mode)) {
    throw new ValidationError(`options apply to choose and select mode only, not ${mode}`);
  }
  assertUniqueOptionIds(options);
}

/**
 * A choose or select card has to have something to choose from: its own list,
 * or the queue's. Checked after ingest so the message can name the card.
 */
function checkCardsHaveOptions(cards: NewCard[], queue: Pick<Queue, 'mode' | 'options'>): void {
  if (!usesOptions(queue.mode) || queue.options !== null) return;
  const orphan = cards.find((card) => card.options === null);
  if (orphan === undefined) return;
  throw new ValidationError(
    `card ${orphan.ref}: this ${queue.mode} queue has no options, so every card needs its own ` +
      `(set the queue's with PATCH, or give the card an options list)`,
  );
}

export function ownerRoutes(deps: AppDeps): Hono {
  const r = new Hono();
  const now = deps.now ?? ((): Date => new Date());

  // Every route takes the id or the link name: `trainything status jarvis-visualizer`.
  const mustQueue = async (idOrSlug: string): Promise<Queue> => {
    const q = (await deps.store.getQueue(idOrSlug)) ?? (await deps.store.getQueueByShareToken(idOrSlug));
    if (q === undefined) throw new NotFoundError('queue', idOrSlug);
    return q;
  };

  const tokenTaken = async (token: string): Promise<boolean> =>
    (await deps.store.getQueueByShareToken(token)) !== undefined;

  const localReviewUrl = (q: Queue): string => `${deps.localUrl}/r/${q.share_token}`;

  const publicReviewUrl = (q: Queue): string | null => {
    const live = deps.tunnel?.current();
    if (!live) return null;
    return `${live.public_url}/r/${q.share_token}`;
  };

  // --- queues -------------------------------------------------------------

  r.post('/queues', async (c) => {
    const config = QueueConfigSchema.parse(await readJson(c));
    checkOptions(config.options, config.mode);
    const created_at = now().toISOString();

    // Always issue a share token: the reviewer link works over localhost long
    // before anyone asks for a tunnel, and `share` then has nothing to mint.
    // By default it is the title as a slug, so the link reads as a name.
    const share_token = await chooseShareToken({
      slug: config.slug,
      title: config.title,
      taken: tokenTaken,
      mint: newShareToken,
    });
    const queue = await deps.store.createQueue({
      id: newId('q'),
      owner_id: 'local',
      project: config.project ?? path.basename(process.cwd()),
      title: config.title,
      intro: config.intro ?? null,
      outro: config.outro ?? null,
      mode: config.mode,
      feedback: config.feedback,
      identity: config.identity,
      order: config.order,
      completion: config.completion,
      options: config.options ?? null,
      prompt: config.prompt ?? null,
      target: config.target ?? null,
      share_token,
      created_at,
    });

    let share_url: string | null = null;
    if (config.public && deps.tunnel !== null) {
      await deps.tunnel.start(deps.localUrl);
      share_url = publicReviewUrl(queue);
      if (share_url !== null) await deps.store.setPublicUrl(queue.id, share_url);
    }

    const body: CreateQueueResponse = {
      queue_id: queue.id,
      local_url: localReviewUrl(queue),
      share_url,
      queue,
    };
    return c.json(body, 201);
  });

  r.get('/queues', async (c) => {
    const project = c.req.query('project');
    const queues = await deps.store.listQueues(project === undefined ? undefined : { project });
    const at = now();
    const entries: QueueListEntry[] = [];
    for (const q of queues) {
      const counts = await deps.store.countsForQueue(q.id);
      // The dashboard's list row shows disagreement and "last activity" (plan
      // §12 D1), so the list pays the same per-queue cost `status` does.
      const cards = await deps.store.cardsForQueue(q.id);
      const judgments = await deps.store.judgmentsForQueue(q.id);
      entries.push({
        queue_id: q.id,
        slug: q.share_token,
        title: q.title,
        project: q.project,
        status: q.status,
        progress: {
          cards: counts.cards,
          judged: counts.judged,
          reviewers: counts.reviewers,
          contested: contestedCount(q.mode, cards.map((card) => card.id), judgments),
          done: completionState(q, counts, at).done,
        },
        created_at: q.created_at,
        last_activity_at: await deps.store.lastActivityForQueue(q.id),
      });
    }
    return c.json(entries);
  });

  r.get('/queues/:id/status', async (c) => {
    const q = await mustQueue(c.req.param('id'));
    const counts = await deps.store.countsForQueue(q.id);
    const { done, reason } = completionState(q, counts, now());
    const cards = await deps.store.cardsForQueue(q.id);
    const judgments = await deps.store.judgmentsForQueue(q.id);

    const body: QueueStatusResponse = {
      queue_id: q.id,
      status: q.status,
      cards: counts.cards,
      judged: counts.judged,
      judgments: counts.judgments,
      reviewers: counts.reviewers,
      coverage: counts.mean_per_card,
      min_per_card: counts.min_per_card,
      done,
      reason,
      contested: contestedCount(q.mode, cards.map((card) => card.id), judgments),
      share_url: publicReviewUrl(q),
      local_url: localReviewUrl(q),
    };
    return c.json(body);
  });

  // --- results ------------------------------------------------------------

  const copyBlobsAlongside = async (cards: CardWithItems[], dir: string): Promise<void> => {
    const blobsDir = path.join(dir, 'blobs');
    let made = false;
    const seen = new Set<string>();
    for (const card of cards) {
      for (const item of card.items) {
        const rel = relativeBlobPath(item);
        if (rel === null || item.blob_sha === null || seen.has(rel)) continue;
        seen.add(rel);
        if (!made) {
          await mkdir(blobsDir, { recursive: true });
          made = true;
        }
        const dest = path.join(dir, rel);
        if (await exists(dest)) continue;
        try {
          await copyFile(deps.blobs.localPath(item.blob_sha), dest);
        } catch {
          // Hosted blob stores have no local path; fall back to the bytes.
          await writeFile(dest, await deps.blobs.read(item.blob_sha));
        }
      }
    }
  };

  /**
   * The whole result as one file: `results.json` with the relative
   * `blobs/<sha><ext>` srcs `--out` writes, plus every blob it names
   * (plan §12 D1). Streamed one entry at a time, so a queue of video clips
   * never sits in memory.
   */
  r.get('/queues/:id/results/bundle.zip', async (c) => {
    const q = await mustQueue(c.req.param('id'));
    const cards = await deps.store.cardsForQueue(q.id);
    const judgments = await deps.store.judgmentsForQueue(q.id);
    const reviewers = await deps.store.reviewersForQueue(q.id);

    const doc = buildResults({ queue: q, cards, judgments, reviewers, itemSrc: relativeBlobPath });
    const rendered = renderResults(doc, 'json');
    const json = new Uint8Array(Buffer.from(rendered.body, 'utf8'));
    const entries: ZipEntry[] = [
      { name: rendered.filename, size: json.byteLength, read: async () => json },
    ];

    // One entry per distinct blob: two cards sharing an image share a file.
    const seen = new Set<string>();
    for (const card of cards) {
      for (const item of card.items) {
        const name = relativeBlobPath(item);
        if (name === null || item.blob_sha === null || seen.has(name)) continue;
        seen.add(name);
        const sha = item.blob_sha;
        const size = await deps.blobs.size(sha);
        if (size === undefined) throw new NotFoundError('blob', sha);
        entries.push({ name, size, read: () => deps.blobs.read(sha) });
      }
    }

    const refusal = zipTooLarge(entries);
    if (refusal !== undefined) return c.json({ error: refusal }, 413);

    return c.body(zipStream(entries, { at: now() }), 200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${attachmentName(q, 'results.zip')}"`,
      // The contents change with every judgment.
      'Cache-Control': 'no-store',
    });
  });

  r.get('/queues/:id/results', async (c) => {
    const q = await mustQueue(c.req.param('id'));

    const requested = c.req.query('format') ?? 'json';
    if (!(RESULT_FORMATS as readonly string[]).includes(requested)) {
      throw new ValidationError(`unknown format: ${requested} (want one of ${RESULT_FORMATS.join(', ')})`);
    }
    const format = requested as ResultFormat;
    const includeContested = truthy(c.req.query('include_contested'));

    const out = c.req.query('out');
    const cwd = c.req.query('cwd') ?? process.cwd();
    const outPath = out === undefined || out === '' ? undefined : path.resolve(cwd, out);

    const cards = await deps.store.cardsForQueue(q.id);
    const judgments = await deps.store.judgmentsForQueue(q.id);
    const reviewers = await deps.store.reviewersForQueue(q.id);

    // Design §10.1: relative `blobs/<sha><ext>` when the document is written to
    // disk (the blobs land next to it), absolute when it is returned inline.
    const itemSrc = (item: Item): string | null => {
      if (item.blob_sha === null) return null;
      if (outPath !== undefined) return relativeBlobPath(item);
      try {
        return deps.blobs.localPath(item.blob_sha);
      } catch {
        return null;
      }
    };

    const doc = buildResults({ queue: q, cards, judgments, reviewers, itemSrc });
    const rendered = renderResults(doc, format, { includeContested });

    if (outPath === undefined) {
      const headers: Record<string, string> = { 'content-type': rendered.contentType };
      // `?download=1` is the dashboard's download button; without it the same
      // URL is what the CLI reads and prints (plan §12 D1).
      if (truthy(c.req.query('download'))) {
        headers['content-disposition'] = `attachment; filename="${attachmentName(q, rendered.filename)}"`;
      }
      return c.body(rendered.body, 200, headers);
    }

    const dir = path.dirname(outPath);
    await mkdir(dir, { recursive: true });
    await writeFile(outPath, rendered.body, 'utf8');
    // Only the canonical document points at blobs by relative path, so only it
    // needs them copied alongside.
    if (format === 'json') await copyBlobsAlongside(cards, dir);

    return c.json({ path: outPath, bytes: Buffer.byteLength(rendered.body), format });
  });

  // --- cards --------------------------------------------------------------

  r.post('/queues/:id/cards', async (c) => {
    const q = await mustQueue(c.req.param('id'));
    if (q.status === 'closed') {
      throw new ValidationError(`queue ${q.id} is closed; cards cannot be added`);
    }

    const req = AddCardsRequestSchema.parse(await readJson(c));
    const counts = await deps.store.countsForQueue(q.id);
    const { cards, warnings } = await ingestRequest({
      req,
      mode: q.mode,
      startIndex: counts.cards,
      blobs: deps.blobs,
      store: deps.store,
      serverCwd: process.cwd(),
    });

    checkCardsHaveOptions(cards, q);
    await deps.store.addCards(q.id, cards);

    const body: AddCardsResponse = {
      added: cards.length,
      total: counts.cards + cards.length,
      warnings,
    };
    return c.json(body);
  });

  // --- sharing and lifecycle ----------------------------------------------

  r.post('/queues/:id/share', async (c) => {
    let q = await mustQueue(c.req.param('id'));
    const request = ShareRequestSchema.parse(await readJson(c));
    if (deps.tunnel === null) {
      return c.json({ error: 'no tunnel provider configured' }, 501);
    }

    // Renaming the link: the old path stops resolving, so `changed` says so.
    if (request.slug !== undefined) {
      const token = await chooseShareToken({
        slug: request.slug,
        title: q.title,
        taken: async (t) => t !== q.share_token && (await tokenTaken(t)),
        mint: newShareToken,
      });
      if (token !== q.share_token) {
        await deps.store.setShareToken(q.id, token);
        q = { ...q, share_token: token };
      }
    }

    await deps.tunnel.start(deps.localUrl);
    const share_url = publicReviewUrl(q);
    if (share_url === null) {
      throw new ValidationError('tunnel started but reported no public URL');
    }

    // The tunnel dies with the daemon (plan P4), so the URL last handed out is
    // persisted: after a restart a re-share must say the old link is dead.
    const changed = q.public_url !== null && q.public_url !== share_url;
    if (changed || q.public_url === null) await deps.store.setPublicUrl(q.id, share_url);

    const body: ShareResponse = { share_url, changed };
    return c.json(body);
  });

  r.post('/queues/:id/close', async (c) => {
    const q = await mustQueue(c.req.param('id'));
    // Idempotent: the store keeps the original closed_at.
    const closed = await deps.store.closeQueue(q.id, now().toISOString());
    // `closed_at` is what the CLI prints; the row is what the dashboard
    // re-renders from (plan §12 D2).
    return c.json({ closed_at: closed.closed_at, queue: closed });
  });

  /** The other half of close: reviewers are served cards again (plan §12 D2). */
  r.post('/queues/:id/reopen', async (c) => {
    const q = await mustQueue(c.req.param('id'));
    const body: ReopenResponse = { queue: await deps.store.reopenQueue(q.id) };
    return c.json(body);
  });

  /**
   * The dashboard's settings form (plan §12 D2). Unknown keys are a 400 from
   * the strict schema, `status` among them: close and reopen own the status,
   * and `project` and `public` are decided at create.
   */
  r.patch('/queues/:id', async (c) => {
    const found = await mustQueue(c.req.param('id'));
    const patch = QueuePatchSchema.parse(await readJson(c));

    // `mode` and `order` describe how the judgments already collected were
    // collected; changing them under a half-reviewed queue would silently
    // reinterpret the data. Setting them to what they already are is a no-op.
    const locked: string[] = [];
    if (patch.mode !== undefined && patch.mode !== found.mode) locked.push('mode');
    if (patch.order !== undefined && patch.order !== found.order) locked.push('order');
    const counts = await deps.store.countsForQueue(found.id);
    if (locked.length > 0 && counts.cards > 0) {
      throw new ConflictError(
        `queue ${found.share_token ?? found.id} has ${counts.cards} card${counts.cards === 1 ? '' : 's'}; ` +
          `${locked.join(' and ')} ${locked.length === 1 ? 'is' : 'are'} locked once cards exist`,
      );
    }

    // Options are checked against the mode the queue will have, so switching an
    // empty queue to choose and giving it a list is one call.
    checkOptions(patch.options, patch.mode ?? found.mode);

    // A label or a hint may be reworded at any time, and the list may grow —
    // neither changes what a stored verdict means. Dropping an id, or renaming
    // one (which is a drop plus an add), would, so it locks with mode and order.
    if (patch.options !== undefined && counts.cards > 0 && found.options !== null) {
      const kept = new Set(patch.options.map((o) => o.id));
      const removed = found.options.filter((o) => !kept.has(o.id)).map((o) => o.id);
      if (removed.length > 0) {
        throw new ConflictError(
          `queue ${found.share_token ?? found.id} has cards; option ${removed.length === 1 ? 'id' : 'ids'} ` +
            `${removed.join(', ')} cannot be removed or renamed — judgments already refer to ${removed.length === 1 ? 'it' : 'them'}. ` +
            `Labels and hints can be edited, and new options can be appended.`,
        );
      }
    }

    // Renaming the link follows `share --slug` exactly, including the 409 on a
    // name another queue holds and the old path going dead (design §8).
    let link_changed = false;
    if (patch.slug !== undefined) {
      const token = await chooseShareToken({
        slug: patch.slug,
        title: found.title,
        taken: async (t) => t !== found.share_token && (await tokenTaken(t)),
        mint: newShareToken,
      });
      if (token !== found.share_token) {
        await deps.store.setShareToken(found.id, token);
        link_changed = true;
        // `share` compares the stored public URL against the live one to spot
        // a link that died with the daemon. Move its path with the rename, or
        // the next `share` would blame the tunnel for this rename.
        if (found.public_url !== null) {
          await deps.store.setPublicUrl(found.id, withReviewPath(found.public_url, token));
        }
      }
    }

    const update: QueueUpdate = {};
    if (patch.title !== undefined) update.title = patch.title;
    if (patch.intro !== undefined) update.intro = patch.intro;
    if (patch.outro !== undefined) update.outro = patch.outro;
    if (patch.prompt !== undefined) update.prompt = patch.prompt;
    if (patch.feedback !== undefined) update.feedback = patch.feedback;
    if (patch.identity !== undefined) update.identity = patch.identity;
    if (patch.target !== undefined) update.target = patch.target;
    if (patch.completion !== undefined) update.completion = patch.completion;
    if (patch.mode !== undefined) update.mode = patch.mode;
    if (patch.order !== undefined) update.order = patch.order;
    if (patch.options !== undefined) update.options = patch.options;

    // An empty patch is a 200 no-op that re-reads the row — which is also how
    // the renamed link gets back out of the store.
    const queue = await deps.store.updateQueue(found.id, update);
    const body: PatchQueueResponse = {
      queue,
      local_url: localReviewUrl(queue),
      share_url: publicReviewUrl(queue),
      link_changed,
    };
    return c.json(body);
  });

  // Registered after the more specific `/queues/:id/*` routes.
  r.get('/queues/:id', async (c) => {
    const queue = await mustQueue(c.req.param('id'));
    return c.json({
      queue,
      local_url: localReviewUrl(queue),
      share_url: publicReviewUrl(queue),
    });
  });

  // --- blobs --------------------------------------------------------------

  r.post('/blobs', async (c) => {
    const declared = c.req.header('content-length');
    if (declared !== undefined && Number(declared) > MAX_BLOB_BYTES) {
      return c.json({ error: `blob too large: ${declared} bytes exceeds ${MAX_BLOB_BYTES}` }, 413);
    }

    const contentType = c.req.header('content-type') ?? '';
    let bytes: Uint8Array;
    let mime: string;

    if (contentType.toLowerCase().startsWith('multipart/form-data')) {
      const form = await c.req.parseBody();
      const file = form['file'];
      if (typeof file === 'string' || file === undefined) {
        throw new ValidationError('multipart upload needs a `file` part');
      }
      bytes = new Uint8Array(await file.arrayBuffer());
      mime = file.type !== '' ? file.type : DEFAULT_MIME;
    } else {
      bytes = new Uint8Array(await c.req.arrayBuffer());
      mime = (contentType.split(';')[0] ?? '').trim() || DEFAULT_MIME;
    }

    if (bytes.byteLength === 0) throw new ValidationError('empty blob upload');
    if (bytes.byteLength > MAX_BLOB_BYTES) {
      return c.json({ error: `blob too large: ${bytes.byteLength} bytes exceeds ${MAX_BLOB_BYTES}` }, 413);
    }

    const stored = await deps.blobs.put(bytes);
    await deps.store.putBlobMeta({
      sha256: stored.sha256,
      mime,
      bytes: stored.bytes,
      created_at: now().toISOString(),
    });
    return c.json({ sha256: stored.sha256, bytes: stored.bytes, mime });
  });

  return r;
}
