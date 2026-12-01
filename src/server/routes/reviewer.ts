/**
 * Reviewer routes (design §7, §11.3). Mounted at `/api/r`; scoped by share
 * token, never by the owner bearer token — the tunnel exposes exactly these.
 *
 * The share token is the only credential for reading a queue; the signed
 * cookie (§11.4) identifies *which* reviewer is judging. Media is the one
 * route that needs no cookie: `<img src>` cannot negotiate one, and the token
 * plus the queue-membership check is the auth.
 *
 * Ordering and completion decisions are not made here — `core/serving.ts` and
 * `core/completion.ts` own them; this file composes store calls around them.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { newId } from '../../core/ids.js';
import {
  JoinRequestSchema,
  JudgeRequestSchema,
  ConflictError,
  NotFoundError,
  ValidationError,
  type CardWithItems,
  type JoinResponse,
  type JudgeResponse,
  type NextResponse,
  type Queue,
  type Reviewer,
  type ReviewerCard,
  type ReviewerItem,
  type ReviewerProgress,
  type ReviewerQueueMeta,
  type UndoResponse,
} from '../../core/model.js';
import { nextDecision, resolveOptions, validateJudgment } from '../../core/serving.js';
import { REVIEWER_COOKIE, requestIsHttps, reviewerCookieHeader, signReviewer, verifyReviewer } from '../cookies.js';
import type { AppDeps } from '../deps.js';
import { parseRange } from '../range.js';
import { jsonBody, nowDate, nowIso } from '../util.js';

/**
 * Bytes `start..end` (inclusive) of a blob as a response body. Streams from
 * disk when the store has a local path, so a video is never held in memory
 * whole; a store without one (hosted, or the in-memory test double) is read
 * and sliced. The slice is copied into an exact-size ArrayBuffer: a pooled
 * Buffer would leak its neighbours into the response.
 */
async function blobBody(deps: AppDeps, sha: string, start: number, end: number): Promise<ReadableStream | ArrayBuffer> {
  let filePath: string | undefined;
  try {
    filePath = deps.blobs.localPath(sha);
  } catch {
    filePath = undefined;
  }
  if (filePath !== undefined) {
    return Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream;
  }
  const bytes = await deps.blobs.read(sha);
  return new Uint8Array(bytes.subarray(start, end + 1)).buffer;
}

const UndoRequestSchema = z.object({ card_id: z.string().min(1) }).strict();

/** Everything a reviewer handler needs, resolved from the token and cookie. */
interface ReviewerContext {
  token: string;
  queue: Queue;
  /** undefined when no cookie, a bad MAC, or a cookie for another queue. */
  reviewer: Reviewer | undefined;
}

function emailHash(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');
}

/**
 * Unknown token → 404 on every route, before anything else is read: a bad
 * token must not be distinguishable from a queue the caller cannot see.
 */
async function resolve(deps: AppDeps, c: Context): Promise<ReviewerContext> {
  const token = c.req.param('token') ?? '';
  const queue = await deps.store.getQueueByShareToken(token);
  if (queue === undefined) throw new NotFoundError('queue', token);

  const reviewerId = verifyReviewer(deps.cookieSecret, getCookie(c, REVIEWER_COOKIE), queue.id);
  let reviewer: Reviewer | undefined;
  if (reviewerId !== undefined) {
    // A valid MAC still proves only that *we* minted the value; the row has to
    // exist and belong to this queue.
    const found = await deps.store.getReviewer(reviewerId);
    if (found !== undefined && found.queue_id === queue.id) reviewer = found;
  }

  return { token, queue, reviewer };
}

function setReviewerCookie(deps: AppDeps, c: Context, ctx: { token: string; queue: Queue }, reviewerId: string): void {
  c.header(
    'Set-Cookie',
    reviewerCookieHeader({
      value: signReviewer(deps.cookieSecret, reviewerId, ctx.queue.id),
      token: ctx.token,
      secure: requestIsHttps((name) => c.req.header(name), c.req.url),
    }),
  );
}

async function progressFor(deps: AppDeps, queue: Queue, reviewerId: string): Promise<ReviewerProgress> {
  const [judged, counts] = await Promise.all([
    deps.store.judgedCountForReviewer(queue.id, reviewerId),
    deps.store.countsForQueue(queue.id),
  ]);
  return { judged, total: counts.cards, target: queue.target };
}

/**
 * Store shape → wire shape. `blob_sha` never crosses this line: bytes are
 * reachable only through `/api/r/:token/media/:item_id`, which re-checks queue
 * membership (design §11.4).
 */
async function toReviewerCard(
  deps: AppDeps,
  token: string,
  queue: Queue,
  card: CardWithItems,
): Promise<ReviewerCard> {
  const items: ReviewerItem[] = [];
  for (const item of card.items) {
    const meta = item.blob_sha === null ? undefined : await deps.store.getBlobMeta(item.blob_sha);
    items.push({
      id: item.id,
      kind: item.kind,
      ref: item.ref,
      text: item.text,
      mime: item.mime,
      width: item.width,
      height: item.height,
      duration_ms: item.duration_ms,
      side: item.side,
      bytes: meta?.bytes ?? null,
      meta: item.meta,
      media_url: item.blob_sha === null ? null : `/api/r/${token}/media/${item.id}`,
    });
  }
  // The server resolves the queue's default prompt, and the card's answer list
  // against the queue's, so the SPA never has to.
  return {
    id: card.id,
    ref: card.ref,
    prompt: card.prompt ?? queue.prompt,
    label: card.label,
    options: resolveOptions(queue, card),
    meta: card.meta,
    items,
  };
}

/**
 * What `next` answers. With `ahead`, a served card brings `upcoming`: the card
 * that would follow it, found by asking the store again with this one left
 * out. Under coverage order that is a guess (another reviewer may move the
 * counts first), which is why the browser treats it as a hint.
 */
async function nextBody(
  deps: AppDeps,
  token: string,
  queue: Queue,
  reviewerId: string,
  ahead: boolean,
  prefer?: string,
): Promise<NextResponse> {
  const counts = await deps.store.countsForQueue(queue.id);
  const pick = prefer === undefined || prefer === '' ? {} : { prefer };
  const candidate = await deps.store.nextCardFor(queue.id, reviewerId, queue.order, pick);
  const decision = nextDecision({ queue, counts, now: nowDate(deps), candidate });
  const progress: ReviewerProgress = {
    judged: await deps.store.judgedCountForReviewer(queue.id, reviewerId),
    total: counts.cards,
    target: queue.target,
  };
  if (decision.kind === 'done') return { done: true, reason: decision.reason, progress };

  const body: NextResponse = {
    done: false,
    card: await toReviewerCard(deps, token, queue, decision.card),
    progress,
  };
  if (ahead) {
    const after = await deps.store.nextCardFor(queue.id, reviewerId, queue.order, { exclude: [decision.card.id] });
    body.upcoming = after === undefined ? null : await toReviewerCard(deps, token, queue, after);
  }
  return body;
}

export function reviewerRoutes(deps: AppDeps): Hono {
  const r = new Hono();

  // --- queue meta ----------------------------------------------------------
  r.get('/:token', async (c) => {
    const { queue, reviewer } = await resolve(deps, c);
    const counts = await deps.store.countsForQueue(queue.id);

    let who: ReviewerQueueMeta['reviewer'] = null;
    if (reviewer !== undefined) {
      await deps.store.touchReviewer(reviewer.id, nowIso(deps));
      who = {
        id: reviewer.id,
        name: reviewer.name,
        judged: await deps.store.judgedCountForReviewer(queue.id, reviewer.id),
      };
    }

    const body: ReviewerQueueMeta = {
      queue_id: queue.id,
      title: queue.title,
      intro: queue.intro,
      outro: queue.outro,
      mode: queue.mode,
      feedback: queue.feedback,
      identity: queue.identity,
      status: queue.status,
      total: counts.cards,
      prompt: queue.prompt,
      target: queue.target,
      options: queue.options,
      reviewer: who,
    };
    return c.json(body);
  });

  // --- join ----------------------------------------------------------------
  // A closed queue still accepts joins: the reviewer lands on the done screen
  // via `next`, which is friendlier than a dead landing page.
  r.post('/:token/join', async (c) => {
    const ctx = await resolve(deps, c);
    const { queue } = ctx;
    const at = nowIso(deps);

    let reviewer = ctx.reviewer;
    if (reviewer === undefined) {
      if (queue.identity === 'anonymous') {
        // No identity to key on, so every join is a new reviewer; the unique
        // (queue_id, email_hash) index needs a value, hence the `anon:` id.
        reviewer = await deps.store.upsertReviewer({
          id: newId('rv'),
          queue_id: queue.id,
          name: null,
          email: null,
          email_hash: `anon:${newId('rv')}`,
          created_at: at,
        });
      } else {
        const req = JoinRequestSchema.parse(await jsonBody(c));
        const name = req.name ?? '';
        const email = req.email ?? '';
        if (name === '' || email === '') {
          throw new ValidationError('name and email are required to join this queue');
        }
        // upsertReviewer keys on (queue_id, email_hash): a returning reviewer
        // gets their existing id and keeps the name they first gave.
        reviewer = await deps.store.upsertReviewer({
          id: newId('rv'),
          queue_id: queue.id,
          name,
          email,
          email_hash: emailHash(email),
          created_at: at,
        });
      }
    } else {
      await deps.store.touchReviewer(reviewer.id, at);
    }

    const judged = await deps.store.judgedCountForReviewer(queue.id, reviewer.id);
    setReviewerCookie(deps, c, ctx, reviewer.id);
    const body: JoinResponse = { reviewer: { id: reviewer.id, name: reviewer.name, judged } };
    return c.json(body);
  });

  // --- next ----------------------------------------------------------------
  r.get('/:token/next', async (c) => {
    const { token, queue, reviewer } = await resolve(deps, c);
    if (reviewer === undefined) return c.json({ error: 'join first' }, 401);
    return c.json(await nextBody(deps, token, queue, reviewer.id, c.req.query('ahead') === '1'));
  });

  // --- judge ---------------------------------------------------------------
  r.post('/:token/judge', async (c) => {
    const { token, queue, reviewer } = await resolve(deps, c);
    if (reviewer === undefined) return c.json({ error: 'join first' }, 401);

    const req = JudgeRequestSchema.parse(await jsonBody(c));
    const card = await deps.store.getCard(req.card_id);
    if (card === undefined || card.queue_id !== queue.id) throw new NotFoundError('card', req.card_id);

    // Rejects closed queues, wrong-mode verdicts, and a missing note when the
    // queue requires one; drops the note entirely when feedback is off. The
    // card goes in too: in choose, select and match what is legal is decided by
    // this card's own options and items.
    const { verdict, note } = validateJudgment(queue, req, card);

    // A duplicate (card, reviewer) raises DuplicateJudgmentError → 409, and
    // the client fetches `next`. That is the once-per-reviewer invariant
    // (design §8.8) enforced at the last possible moment.
    const judgment = await deps.store.insertJudgment({
      id: newId('j'),
      card_id: req.card_id,
      reviewer_id: reviewer.id,
      verdict,
      note,
      ms: req.ms ?? null,
      created_at: nowIso(deps),
    });

    const body: JudgeResponse = {
      judgment_id: judgment.id,
      progress: await progressFor(deps, queue, reviewer.id),
    };
    // `ahead=1`: the next card and the one after it ride back with the verdict,
    // so the browser never waits on a second request between cards. `prefer`
    // names the card it has already drawn; it wins a coverage tie.
    if (c.req.query('ahead') === '1') {
      body.next = await nextBody(deps, token, queue, reviewer.id, true, c.req.query('prefer'));
    }
    return c.json(body);
  });

  // --- undo ----------------------------------------------------------------
  r.post('/:token/undo', async (c) => {
    const { queue, reviewer } = await resolve(deps, c);
    if (reviewer === undefined) return c.json({ error: 'join first' }, 401);

    // Plan-note §5.1: no clock. A reviewer may take back their newest
    // judgment in an open queue, one step at a time; a closed queue keeps
    // what it was closed with.
    if (queue.status === 'closed') throw new ConflictError('queue is closed');
    const req = UndoRequestSchema.parse(await jsonBody(c));
    const ok = await deps.store.deleteLatestJudgment(req.card_id, reviewer.id);
    const body: UndoResponse = { ok, progress: await progressFor(deps, queue, reviewer.id) };
    return c.json(body);
  });

  // --- media ---------------------------------------------------------------
  // No cookie: an <img> tag cannot join. The share token plus the
  // item-in-queue check is the auth, and there is no way to enumerate blobs.
  r.on(['GET', 'HEAD'], '/:token/media/:item_id', async (c) => {
    const { queue } = await resolve(deps, c);
    const itemId = c.req.param('item_id') ?? '';

    const item = await deps.store.itemInQueue(queue.id, itemId);
    if (item === undefined || item.blob_sha === null) throw new NotFoundError('item', itemId);

    const sha = item.blob_sha;
    const meta = await deps.store.getBlobMeta(sha);
    const size = await deps.blobs.size(sha);
    if (size === undefined) throw new NotFoundError('blob', itemId);

    const headers: Record<string, string> = {
      'Content-Type': item.mime ?? meta?.mime ?? 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      // Content-addressed: the bytes behind this URL can never change.
      // `private` because the URL carries a share token.
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    };

    if (c.req.method === 'HEAD') return c.body(null, 200, { ...headers, 'Content-Length': String(size) });

    const range = parseRange(c.req.header('range'), size);
    if (range === 'unsatisfiable') {
      return c.body(null, 416, { ...headers, 'Content-Range': `bytes */${size}` });
    }
    const { start, end } = range ?? { start: 0, end: size - 1 };
    headers['Content-Length'] = String(end - start + 1);
    if (range !== undefined) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    return c.body(await blobBody(deps, sha, start, end), range === undefined ? 200 : 206, headers);
  });

  return r;
}
