/**
 * Owner routes (design §11.3). Mounted at `/api`; bearer auth is applied in
 * app.ts so this file never re-checks it.
 *
 * Everything here is owner-facing: create a queue, add cards to it, watch it
 * fill up, share it, close it, read the results. The reviewer surface lives in
 * ./reviewer.ts and is the only thing a tunnel is allowed to reach.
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
  QueueConfigSchema,
  RESULT_FORMATS,
  ValidationError,
  NotFoundError,
  type AddCardsResponse,
  type CardWithItems,
  type CreateQueueResponse,
  type Item,
  type Queue,
  type QueueListEntry,
  type QueueStatusResponse,
  type ResultFormat,
  type ShareResponse,
  ShareRequestSchema,
} from '../../core/model.js';
import { buildResults, renderResults } from '../../core/results/index.js';
import { ingestRequest } from '../../infra/materialize.js';
import type { AppDeps } from '../deps.js';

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
      mode: config.mode,
      feedback: config.feedback,
      identity: config.identity,
      order: config.order,
      completion: config.completion,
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
          done: completionState(q, counts, at).done,
        },
        created_at: q.created_at,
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
      return c.body(rendered.body, 200, { 'content-type': rendered.contentType });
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
    return c.json({ closed_at: closed.closed_at });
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
