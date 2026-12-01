/**
 * Reviewer HTTP surface, in-process (plan P2 + P4, design §7, §11.3, §11.4).
 *
 * Everything goes through `createApp` against a `:memory:` store and a real
 * DiskBlobStore in a temp dir: these tests are the contract the SPA is built
 * against, so they exercise headers, cookies and status codes, not internals.
 */
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { newShareToken } from '../../src/core/ids.js';
import type {
  Completion,
  Feedback,
  Identity,
  JoinResponse,
  Judgment,
  Mode,
  NewCard,
  NextResponse,
  Option,
  Order,
  Queue,
  ReviewerQueueMeta,
} from '../../src/core/model.js';
import { DiskBlobStore } from '../../src/infra/disk-blobs.js';
import { SqliteStore } from '../../src/infra/sqlite-store.js';
import { createApp } from '../../src/server/app.js';

const SECRET = 'cookie-secret-for-tests';
const SPRITES = fileURLToPath(new URL('../fixtures/sprites/', import.meta.url));
const AT = '2026-09-09T10:00:00.000Z';

let dir: string;
let store: SqliteStore;
let blobs: DiskBlobStore;
let app: Hono;
let clock: Date;

interface SeedOptions {
  id: string;
  /** image cards, by sprite fixture basename */
  refs?: string[];
  /** inline text cards, by ref */
  texts?: string[];
  title?: string;
  intro?: string | null;
  outro?: string | null;
  mode?: Mode;
  feedback?: Feedback;
  identity?: Identity;
  order?: Order;
  completion?: Completion;
  options?: Option[] | null;
  /** queue-level default card prompt */
  prompt?: string | null;
  /** soft per-reviewer goal */
  target?: number | null;
  closed?: boolean;
}

interface Seeded {
  queue: Queue;
  token: string;
  cards: NewCard[];
}

async function seedQueue(opts: SeedOptions): Promise<Seeded> {
  await store.createQueue({
    id: opts.id,
    owner_id: 'ow_local',
    project: 'vn-sprites',
    title: opts.title ?? 'Batch 07 sprites',
    intro: opts.intro === undefined ? 'Reject anything off-model.' : opts.intro,
    outro: opts.outro ?? null,
    mode: opts.mode ?? 'single',
    feedback: opts.feedback ?? 'optional',
    identity: opts.identity ?? 'name_email',
    order: opts.order ?? 'coverage',
    options: opts.options ?? null,
    completion: opts.completion ?? {},
    prompt: opts.prompt ?? null,
    target: opts.target ?? null,
    share_token: null,
    created_at: AT,
  });
  const token = newShareToken();
  await store.setShareToken(opts.id, token);

  const cards: NewCard[] = [];
  for (const ref of opts.refs ?? ['s001', 's002']) {
    const data = new Uint8Array(await readFile(path.join(SPRITES, `${ref}.png`)));
    const { sha256, bytes } = await blobs.put(data);
    await store.putBlobMeta({ sha256, mime: 'image/png', bytes, created_at: AT });
    cards.push({
      id: `c_${opts.id}_${ref}`,
      ref,
      prompt: 'Does the hair match the reference?',
      label: null,
      options: null,
      meta: {},
      items: [
        {
          id: `i_${opts.id}_${ref}`,
          kind: 'image',
          ref: `${ref}.png`,
          side: null,
          meta: {},
          blob_sha: sha256,
          text: null,
          mime: 'image/png',
          width: 64,
          height: 64,
          duration_ms: null,
        },
      ],
    });
  }
  for (const ref of opts.texts ?? ['line-1']) {
    cards.push({
      id: `c_${opts.id}_${ref}`,
      ref,
      prompt: null,
      label: null,
      options: null,
      meta: {},
      items: [
        {
          id: `i_${opts.id}_${ref}`,
          kind: 'text',
          ref,
          side: null,
          meta: {},
          blob_sha: null,
          text: 'Ellis leans on the railing and says nothing.',
          mime: null,
          width: null,
          height: null,
          duration_ms: null,
        },
      ],
    });
  }
  await store.addCards(opts.id, cards);
  if (opts.closed) await store.closeQueue(opts.id, '2026-09-09T11:00:00.000Z');

  const queue = await store.getQueue(opts.id);
  if (queue === undefined) throw new Error('seed failed');
  return { queue, token, cards };
}

function headers(cookie?: string, extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = { ...extra };
  if (cookie !== undefined) h['Cookie'] = cookie;
  return h;
}

async function get(pathname: string, cookie?: string, extra?: Record<string, string>): Promise<Response> {
  return await app.request(pathname, { headers: headers(cookie, extra) });
}

async function post(
  pathname: string,
  body?: unknown,
  cookie?: string,
  extra?: Record<string, string>,
): Promise<Response> {
  return await app.request(pathname, {
    method: 'POST',
    headers: headers(cookie, { 'Content-Type': 'application/json', ...extra }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** The `name=value` pair from Set-Cookie, ready to send back as `Cookie`. */
function cookieOf(res: Response): string {
  const raw = res.headers.get('set-cookie');
  expect(raw, 'expected a Set-Cookie header').toBeTruthy();
  return (raw ?? '').split(';')[0] ?? '';
}

async function join(
  token: string,
  body?: unknown,
  extra?: Record<string, string>,
): Promise<{ res: Response; cookie: string; reviewer: JoinResponse['reviewer'] }> {
  const res = await post(`/api/r/${token}/join`, body, undefined, extra);
  expect(res.status).toBe(200);
  const parsed = (await res.clone().json()) as JoinResponse;
  return { res, cookie: cookieOf(res), reviewer: parsed.reviewer };
}

async function next(token: string, cookie: string): Promise<NextResponse> {
  const res = await get(`/api/r/${token}/next`, cookie);
  expect(res.status).toBe(200);
  return (await res.json()) as NextResponse;
}

/** Judge every card this reviewer is served; returns the refs in order. */
async function judgeUntilDone(
  token: string,
  cookie: string,
  verdict = 'accept',
): Promise<{ refs: string[]; reason: string }> {
  const refs: string[] = [];
  for (let i = 0; i < 50; i++) {
    const body = await next(token, cookie);
    if (body.done) return { refs, reason: body.reason };
    refs.push(body.card.ref);
    const res = await post(`/api/r/${token}/judge`, { card_id: body.card.id, verdict }, cookie);
    expect(res.status).toBe(200);
  }
  throw new Error('next never reported done');
}

function countByCard(judgments: Judgment[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const j of judgments) counts.set(j.card_id, (counts.get(j.card_id) ?? 0) + 1);
  return counts;
}

describe('reviewer routes', () => {
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'tt-reviewer-'));
    store = new SqliteStore(':memory:');
    blobs = new DiskBlobStore(path.join(dir, 'blobs'));
    clock = new Date('2026-09-09T12:00:00.000Z');
    app = createApp({
      store,
      blobs,
      tunnel: null,
      ownerToken: 'owner-token-for-tests',
      cookieSecret: SECRET,
      uiDir: null,
      version: '0.0.1-test',
      localUrl: 'http://127.0.0.1:4747',
      now: () => clock,
    });
  });

  afterEach(async () => {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });

  // --- 1. unknown token ----------------------------------------------------

  it('404s every route for an unknown share token', async () => {
    const responses = [
      await get('/api/r/nosuchtoken'),
      await post('/api/r/nosuchtoken/join', { name: 'Ana', email: 'ana@example.com' }),
      await get('/api/r/nosuchtoken/next'),
      await post('/api/r/nosuchtoken/judge', { card_id: 'c_x', verdict: 'accept' }),
      await post('/api/r/nosuchtoken/undo', { card_id: 'c_x' }),
      await get('/api/r/nosuchtoken/media/i_x'),
    ];
    for (const res of responses) {
      expect(res.status).toBe(404);
      const body = (await res.json()) as { error: string };
      expect(typeof body.error).toBe('string');
    }
  });

  // --- 2. queue meta before joining ---------------------------------------

  it('returns queue meta with reviewer: null before joining', async () => {
    const { token } = await seedQueue({ id: 'q_meta', refs: ['s001', 's002'], texts: ['line-1'] });
    const res = await get(`/api/r/${token}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      queue_id: 'q_meta',
      title: 'Batch 07 sprites',
      intro: 'Reject anything off-model.',
      outro: null,
      mode: 'single',
      feedback: 'optional',
      identity: 'name_email',
      status: 'open',
      total: 3,
      prompt: null,
      target: null,
      options: null,
      reviewer: null,
    } satisfies ReviewerQueueMeta);
  });

  it('carries the owner\'s sign-off in the queue meta', async () => {
    const { token } = await seedQueue({ id: 'q_outro', outro: 'Expect your results by email tomorrow.' });
    const res = await get(`/api/r/${token}`);
    expect(((await res.json()) as ReviewerQueueMeta).outro).toBe('Expect your results by email tomorrow.');
  });

  // --- 3. join and the cookie ---------------------------------------------

  it('sets a path-scoped HttpOnly cookie on join, Secure only over https', async () => {
    const { token } = await seedQueue({ id: 'q_join' });

    const plain = await post(`/api/r/${token}/join`, { name: 'Ana', email: 'ana@example.com' });
    expect(plain.status).toBe(200);
    const header = plain.headers.get('set-cookie') ?? '';
    expect(header).toContain('tt_rv=');
    expect(header).toContain(`Path=/api/r/${token}`);
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Lax');
    expect(header).toContain('Max-Age=31536000');
    expect(header).not.toContain('Secure');

    const forwarded = await post(
      `/api/r/${token}/join`,
      { name: 'Ana', email: 'ana@example.com' },
      undefined,
      { 'X-Forwarded-Proto': 'https' },
    );
    expect(forwarded.headers.get('set-cookie') ?? '').toContain('; Secure');

    // A server that terminates TLS itself gets Secure from the URL alone.
    const direct = await app.request(`https://example.test/api/r/${token}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Ana', email: 'ana@example.com' }),
    });
    expect(direct.headers.get('set-cookie') ?? '').toContain('; Secure');
  });

  it('400s a name_email join that is missing the email', async () => {
    const { token } = await seedQueue({ id: 'q_ident' });
    for (const body of [{ name: 'Ana' }, { email: 'ana@example.com' }, {}, undefined]) {
      const res = await post(`/api/r/${token}/join`, body);
      expect(res.status).toBe(400);
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });

  it('joins an anonymous queue with an empty body, one reviewer per join', async () => {
    const { token } = await seedQueue({ id: 'q_anon', identity: 'anonymous' });

    const first = await join(token, {});
    expect(first.reviewer.name).toBeNull();
    const second = await join(token, undefined);
    expect(second.reviewer.id).not.toBe(first.reviewer.id);

    const reviewers = await store.reviewersForQueue('q_anon');
    expect(reviewers).toHaveLength(2);
    for (const r of reviewers) {
      expect(r.email).toBeNull();
      expect(r.email_hash.startsWith('anon:')).toBe(true);
    }
  });

  // --- 4. returning reviewer ----------------------------------------------

  it('gives a returning reviewer their existing id and progress', async () => {
    const { token, cards } = await seedQueue({ id: 'q_return' });

    const first = await join(token, { name: 'Ana', email: 'Ana@Example.com ' });
    const judged = await post(
      `/api/r/${token}/judge`,
      { card_id: cards[0]?.id, verdict: 'accept' },
      first.cookie,
    );
    expect(judged.status).toBe(200);

    // Same email, different case, no cookie: same reviewer, original name.
    const again = await join(token, { name: 'Someone Else', email: 'ana@example.com' });
    expect(again.reviewer.id).toBe(first.reviewer.id);
    expect(again.reviewer.name).toBe('Ana');
    expect(again.reviewer.judged).toBe(1);

    const meta = (await (await get(`/api/r/${token}`, first.cookie)).json()) as ReviewerQueueMeta;
    expect(meta.reviewer).toEqual({ id: first.reviewer.id, name: 'Ana', judged: 1 });
  });

  it('re-issues the cookie for a cookie-only join and creates nobody new', async () => {
    const { token } = await seedQueue({ id: 'q_recookie' });
    const first = await join(token, { name: 'Ana', email: 'ana@example.com' });

    const res = await post(`/api/r/${token}/join`, undefined, first.cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as JoinResponse;
    expect(body.reviewer.id).toBe(first.reviewer.id);
    expect(cookieOf(res)).toBe(first.cookie);
    expect(await store.reviewersForQueue('q_recookie')).toHaveLength(1);
  });

  // --- 5. cookie integrity -------------------------------------------------

  it('401s next for a tampered cookie or a cookie from another queue', async () => {
    const a = await seedQueue({ id: 'q_a' });
    const b = await seedQueue({ id: 'q_b' });
    const joined = await join(a.token, { name: 'Ana', email: 'ana@example.com' });

    const bare = await get(`/api/r/${a.token}/next`);
    expect(bare.status).toBe(401);
    expect(await bare.json()).toEqual({ error: 'join first' });

    const last = joined.cookie.slice(-1);
    const tampered = `${joined.cookie.slice(0, -1)}${last === 'A' ? 'B' : 'A'}`;
    const bad = await get(`/api/r/${a.token}/next`, tampered);
    expect(bad.status).toBe(401);

    // Valid MAC, wrong queue: the queue id is inside the MAC.
    const crossed = await get(`/api/r/${b.token}/next`, joined.cookie);
    expect(crossed.status).toBe(401);

    // And the good cookie still works.
    expect((await get(`/api/r/${a.token}/next`, joined.cookie)).status).toBe(200);
  });

  // --- 6. once per reviewer ------------------------------------------------

  it('serves each card at most once and 409s a second judgment', async () => {
    const { token, cards } = await seedQueue({ id: 'q_once', refs: ['s001', 's002'], texts: ['line-1'] });
    const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });

    const { refs, reason } = await judgeUntilDone(token, cookie);
    expect(refs.sort()).toEqual(['line-1', 's001', 's002']);
    expect(reason).toBe('seen_all');

    const done = await next(token, cookie);
    expect(done).toEqual({ done: true, reason: 'seen_all', progress: { judged: 3, total: 3, target: null } });

    const dup = await post(`/api/r/${token}/judge`, { card_id: cards[0]?.id, verdict: 'reject' }, cookie);
    expect(dup.status).toBe(409);
  });

  // --- 7. judge validation -------------------------------------------------

  it('rejects a pair verdict in a single-mode queue', async () => {
    const { token, cards } = await seedQueue({ id: 'q_single' });
    const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });
    const res = await post(`/api/r/${token}/judge`, { card_id: cards[0]?.id, verdict: 'a' }, cookie);
    expect(res.status).toBe(400);
  });

  it('requires a note when feedback is required, and drops it when off', async () => {
    const required = await seedQueue({ id: 'q_required', feedback: 'required' });
    const rc = (await join(required.token, { name: 'Ana', email: 'ana@example.com' })).cookie;
    const first = required.cards[0]?.id;

    const empty = await post(`/api/r/${required.token}/judge`, { card_id: first, verdict: 'accept', note: '   ' }, rc);
    expect(empty.status).toBe(400);
    const missing = await post(`/api/r/${required.token}/judge`, { card_id: first, verdict: 'accept' }, rc);
    expect(missing.status).toBe(400);
    const ok = await post(
      `/api/r/${required.token}/judge`,
      { card_id: first, verdict: 'accept', note: '  hair went orange  ' },
      rc,
    );
    expect(ok.status).toBe(200);
    expect((await store.judgmentsForQueue('q_required'))[0]?.note).toBe('hair went orange');

    const off = await seedQueue({ id: 'q_off', feedback: 'off' });
    const oc = (await join(off.token, { name: 'Bo', email: 'bo@example.com' })).cookie;
    const dropped = await post(
      `/api/r/${off.token}/judge`,
      { card_id: off.cards[0]?.id, verdict: 'accept', note: 'ignored' },
      oc,
    );
    expect(dropped.status).toBe(200);
    expect((await store.judgmentsForQueue('q_off'))[0]?.note).toBeNull();
  });

  it('404s a judgment for a card in another queue', async () => {
    const mine = await seedQueue({ id: 'q_mine' });
    const other = await seedQueue({ id: 'q_other' });
    const { cookie } = await join(mine.token, { name: 'Ana', email: 'ana@example.com' });

    const res = await post(`/api/r/${mine.token}/judge`, { card_id: other.cards[0]?.id, verdict: 'accept' }, cookie);
    expect(res.status).toBe(404);
    expect(await store.judgmentsForQueue('q_other')).toEqual([]);
  });

  it('401s judge and undo without a cookie', async () => {
    const { token, cards } = await seedQueue({ id: 'q_nocookie' });
    const judge = await post(`/api/r/${token}/judge`, { card_id: cards[0]?.id, verdict: 'accept' });
    expect(judge.status).toBe(401);
    const undo = await post(`/api/r/${token}/undo`, { card_id: cards[0]?.id });
    expect(undo.status).toBe(401);
  });

  it('stores ms as given and null when absent', async () => {
    const { token, cards } = await seedQueue({ id: 'q_ms' });
    const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });
    await post(`/api/r/${token}/judge`, { card_id: cards[0]?.id, verdict: 'accept', ms: 1234 }, cookie);
    await post(`/api/r/${token}/judge`, { card_id: cards[1]?.id, verdict: 'skip' }, cookie);
    const judgments = await store.judgmentsForQueue('q_ms');
    expect(judgments.map((j) => j.ms).sort()).toEqual([1234, null]);
  });

  // --- 8. ordering ---------------------------------------------------------

  it('spreads three reviewers over six cards in coverage order', async () => {
    const refs = ['s001', 's002', 's003', 's004', 's005', 's006'];
    const { token } = await seedQueue({ id: 'q_cov', refs, texts: [], order: 'coverage' });

    for (const who of ['ana', 'bo', 'cy']) {
      const { cookie } = await join(token, { name: who, email: `${who}@example.com` });
      const { refs: seen } = await judgeUntilDone(token, cookie);
      // Once per reviewer: everyone sees all six, none of them twice.
      expect(new Set(seen).size).toBe(6);
      expect(seen).toHaveLength(6);
    }

    const counts = countByCard(await store.judgmentsForQueue('q_cov'));
    expect(counts.size).toBe(6);
    for (const n of counts.values()) expect(n).toBe(3);
  });

  it('serves a fixed queue in position order', async () => {
    const refs = ['s001', 's002', 's003', 's004'];
    const { token } = await seedQueue({ id: 'q_fixed', refs, texts: [], order: 'fixed' });
    const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });
    const { refs: seen } = await judgeUntilDone(token, cookie);
    expect(seen).toEqual(refs);
  });

  // --- 9. completion -------------------------------------------------------

  it('reports min_reviews once every card has enough eyes', async () => {
    const refs = ['s001', 's002', 's003'];
    const { token } = await seedQueue({
      id: 'q_min',
      refs,
      texts: [],
      completion: { min_reviews_per_card: 2 },
    });

    for (const who of ['ana', 'bo']) {
      const { cookie } = await join(token, { name: who, email: `${who}@example.com` });
      const { refs: seen } = await judgeUntilDone(token, cookie);
      expect(seen).toHaveLength(3);
    }

    const third = await join(token, { name: 'Cy', email: 'cy@example.com' });
    expect(await next(token, third.cookie)).toEqual({
      done: true,
      reason: 'min_reviews',
      progress: { judged: 0, total: 3, target: null },
    });
  });

  it('reports closed, and refuses judgments, on a closed queue', async () => {
    const { token, cards } = await seedQueue({ id: 'q_closed', closed: true });
    const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });

    const body = await next(token, cookie);
    expect(body).toMatchObject({ done: true, reason: 'closed' });

    const res = await post(`/api/r/${token}/judge`, { card_id: cards[0]?.id, verdict: 'accept' }, cookie);
    expect(res.status).toBe(400);
  });

  it('reports deadline once the deadline has passed', async () => {
    const { token } = await seedQueue({
      id: 'q_deadline',
      completion: { deadline: '2026-09-09T11:00:00.000Z' },
    });
    const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });
    // The injected clock is 12:00; the deadline was an hour ago.
    expect(await next(token, cookie)).toMatchObject({ done: true, reason: 'deadline' });
  });

  // --- 10. media -----------------------------------------------------------

  it('serves blob bytes for an item in the queue, and 404s one that is not', async () => {
    const mine = await seedQueue({ id: 'q_media', refs: ['s001'], texts: ['line-1'] });
    const other = await seedQueue({ id: 'q_notmine', refs: ['s002'], texts: [] });
    const original = new Uint8Array(await readFile(path.join(SPRITES, 's001.png')));

    const res = await get(`/api/r/${mine.token}/media/i_q_media_s001`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('content-length')).toBe(String(original.byteLength));
    expect(res.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const served = new Uint8Array(await res.arrayBuffer());
    expect(Buffer.from(served).equals(Buffer.from(original))).toBe(true);

    const head = await app.request(`/api/r/${mine.token}/media/i_q_media_s001`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-type')).toBe('image/png');
    expect(head.headers.get('content-length')).toBe(String(original.byteLength));
    expect((await head.arrayBuffer()).byteLength).toBe(0);

    // An item of another queue is invisible even with a valid token here.
    expect((await get(`/api/r/${mine.token}/media/i_q_notmine_s002`)).status).toBe(404);
    // So is an inline text item (no blob) and an unknown id.
    expect((await get(`/api/r/${mine.token}/media/i_q_media_line-1`)).status).toBe(404);
    expect((await get(`/api/r/${mine.token}/media/i_nope`)).status).toBe(404);
  });

  it('honours single-byte ranges with 206, and answers an impossible one with 416', async () => {
    const mine = await seedQueue({ id: 'q_range', refs: ['s001'], texts: [] });
    const original = new Uint8Array(await readFile(path.join(SPRITES, 's001.png')));
    const size = original.byteLength;
    const url = `/api/r/${mine.token}/media/i_q_range_s001`;
    const ranged = (range: string) => app.request(url, { headers: { Range: range } });

    // The whole thing advertises that ranges are welcome.
    const whole = await get(url);
    expect(whole.status).toBe(200);
    expect(whole.headers.get('accept-ranges')).toBe('bytes');
    expect(whole.headers.get('content-range')).toBeNull();

    // Safari's probe.
    const probe = await ranged('bytes=0-1');
    expect(probe.status).toBe(206);
    expect(probe.headers.get('content-range')).toBe(`bytes 0-1/${size}`);
    expect(probe.headers.get('content-length')).toBe('2');
    expect(probe.headers.get('content-type')).toBe('image/png');
    expect(probe.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(new Uint8Array(await probe.arrayBuffer())).toEqual(original.subarray(0, 2));

    // A seek: from an offset to the end.
    const tail = await ranged('bytes=100-');
    expect(tail.status).toBe(206);
    expect(tail.headers.get('content-range')).toBe(`bytes 100-${size - 1}/${size}`);
    expect(tail.headers.get('content-length')).toBe(String(size - 100));
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(original.subarray(100));

    // The last 50 bytes (players read the moov atom from the end).
    const suffix = await ranged('bytes=-50');
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get('content-range')).toBe(`bytes ${size - 50}-${size - 1}/${size}`);
    expect(new Uint8Array(await suffix.arrayBuffer())).toEqual(original.subarray(size - 50));

    // Past the end.
    const beyond = await ranged(`bytes=${size}-`);
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get('content-range')).toBe(`bytes */${size}`);
    expect((await beyond.arrayBuffer()).byteLength).toBe(0);

    // Multi-range is ignored, not honoured: the whole body with 200.
    const multi = await ranged('bytes=0-1,4-5');
    expect(multi.status).toBe(200);
    expect(multi.headers.get('content-length')).toBe(String(size));
    expect((await multi.arrayBuffer()).byteLength).toBe(size);
  });

  it('maps cards to media urls without leaking the blob sha', async () => {
    const { token } = await seedQueue({ id: 'q_card', refs: ['s001'], texts: ['line-1'], order: 'fixed' });
    const original = new Uint8Array(await readFile(path.join(SPRITES, 's001.png')));
    const sha = createHash('sha256').update(original).digest('hex');
    const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });

    const image = await next(token, cookie);
    if (image.done) throw new Error('expected a card');
    expect(image.card.items[0]).toEqual({
      id: 'i_q_card_s001',
      kind: 'image',
      ref: 's001.png',
      side: null,
      text: null,
      mime: 'image/png',
      width: 64,
      height: 64,
      duration_ms: null,
      bytes: original.byteLength,
      meta: {},
      media_url: `/api/r/${token}/media/i_q_card_s001`,
    });
    expect(image.card.prompt).toBe('Does the hair match the reference?');
    expect(image.progress).toEqual({ judged: 0, total: 2, target: null });
    expect(JSON.stringify(image)).not.toContain(sha);

    await post(`/api/r/${token}/judge`, { card_id: image.card.id, verdict: 'accept' }, cookie);

    const text = await next(token, cookie);
    if (text.done) throw new Error('expected a card');
    expect(text.card.items[0]?.media_url).toBeNull();
    expect(text.card.items[0]?.bytes).toBeNull();
    expect(text.card.items[0]?.text).toBe('Ellis leans on the railing and says nothing.');
    expect(text.progress).toEqual({ judged: 1, total: 2, target: null });
  });

  // --- 11. undo ------------------------------------------------------------

  it('undoes a judgment inside the window and serves the card again', async () => {
    const { token, cards } = await seedQueue({ id: 'q_undo', refs: ['s001'], texts: [] });
    const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });
    const cardId = cards[0]?.id;

    const judged = await post(`/api/r/${token}/judge`, { card_id: cardId, verdict: 'reject' }, cookie);
    expect(await judged.json()).toMatchObject({ progress: { judged: 1, total: 1, target: null } });
    expect(await next(token, cookie)).toMatchObject({ done: true, reason: 'seen_all' });

    const undone = await post(`/api/r/${token}/undo`, { card_id: cardId }, cookie);
    expect(undone.status).toBe(200);
    expect(await undone.json()).toEqual({ ok: true, progress: { judged: 0, total: 1, target: null } });

    const served = await next(token, cookie);
    if (served.done) throw new Error('expected the card back');
    expect(served.card.id).toBe(cardId);
  });

  it('undoes with no clock, newest first, one step at a time', async () => {
    const { token, cards } = await seedQueue({ id: 'q_back', refs: ['s001', 's002', 's003'], texts: [] });
    const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });
    for (const card of cards) {
      const res = await post(`/api/r/${token}/judge`, { card_id: card.id, verdict: 'accept' }, cookie);
      expect(res.status).toBe(200);
    }

    // An hour on, the newest still comes back.
    clock = new Date(clock.getTime() + 3_600_000);
    // Not the newest: refused, nothing changes.
    const older = await post(`/api/r/${token}/undo`, { card_id: cards[0]?.id }, cookie);
    expect(await older.json()).toEqual({ ok: false, progress: { judged: 3, total: 3, target: null } });

    const first = await post(`/api/r/${token}/undo`, { card_id: cards[2]?.id }, cookie);
    expect(await first.json()).toEqual({ ok: true, progress: { judged: 2, total: 3, target: null } });
    const second = await post(`/api/r/${token}/undo`, { card_id: cards[1]?.id }, cookie);
    expect(await second.json()).toEqual({ ok: true, progress: { judged: 1, total: 3, target: null } });
  });

  it('refuses an undo on a closed queue', async () => {
    const { token, cards } = await seedQueue({ id: 'q_shut', refs: ['s001'], texts: [] });
    const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });
    await post(`/api/r/${token}/judge`, { card_id: cards[0]?.id, verdict: 'accept' }, cookie);
    await store.closeQueue('q_shut', clock.toISOString());

    const res = await post(`/api/r/${token}/undo`, { card_id: cards[0]?.id }, cookie);
    expect(res.status).toBe(409);
    expect(await store.judgedCountForReviewer('q_shut', (await store.reviewersForQueue('q_shut'))[0]!.id)).toBe(1);
  });

  // --- 12. queue prompt and target -----------------------------------------

  it('carries the queue prompt and target in the landing meta', async () => {
    const { token } = await seedQueue({
      id: 'q_meta_pt',
      refs: ['s001'],
      texts: [],
      prompt: 'Is this on-model?',
      target: 20,
    });
    const meta = (await (await get(`/api/r/${token}`)).json()) as ReviewerQueueMeta;
    expect(meta.prompt).toBe('Is this on-model?');
    expect(meta.target).toBe(20);
  });

  it('serves the queue prompt on a card that has none, and keeps a card its own', async () => {
    // s001 carries 'Does the hair match the reference?'; line-1 carries none.
    const { token } = await seedQueue({
      id: 'q_prompt',
      refs: ['s001'],
      texts: ['line-1'],
      order: 'fixed',
      prompt: 'Is this on-model?',
    });
    const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });

    const own = await next(token, cookie);
    if (own.done) throw new Error('expected a card');
    expect(own.card.prompt).toBe('Does the hair match the reference?');
    await post(`/api/r/${token}/judge`, { card_id: own.card.id, verdict: 'accept' }, cookie);

    const inherited = await next(token, cookie);
    if (inherited.done) throw new Error('expected a card');
    expect(inherited.card.ref).toBe('line-1');
    // The server resolved the default; the SPA never sees null here.
    expect(inherited.card.prompt).toBe('Is this on-model?');
  });

  it('leaves a card prompt null when neither the card nor the queue has one', async () => {
    const { token } = await seedQueue({ id: 'q_noprompt', refs: [], texts: ['line-1'] });
    const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });
    const served = await next(token, cookie);
    if (served.done) throw new Error('expected a card');
    expect(served.card.prompt).toBeNull();
  });

  it('reports the target in progress through join, next, judge and undo', async () => {
    const { token } = await seedQueue({ id: 'q_target', refs: ['s001', 's002'], texts: [], target: 2 });

    // `join` answers with the reviewer only (JoinResponse), so the target the
    // reviewer sees right after joining comes from the landing meta.
    const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });
    const meta = (await (await get(`/api/r/${token}`, cookie)).json()) as ReviewerQueueMeta;
    expect(meta.target).toBe(2);

    const served = await next(token, cookie);
    if (served.done) throw new Error('expected a card');
    expect(served.progress).toEqual({ judged: 0, total: 2, target: 2 });

    const judged = await post(`/api/r/${token}/judge`, { card_id: served.card.id, verdict: 'accept' }, cookie);
    expect(judged.status).toBe(200);
    expect(await judged.json()).toMatchObject({ progress: { judged: 1, total: 2, target: 2 } });

    const undone = await post(`/api/r/${token}/undo`, { card_id: served.card.id }, cookie);
    expect(await undone.json()).toEqual({ ok: true, progress: { judged: 0, total: 2, target: 2 } });
  });

  it('keeps serving cards past the target: it never makes the queue done', async () => {
    const { token } = await seedQueue({ id: 'q_soft', refs: ['s001', 's002', 's003'], texts: [], target: 1 });
    const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });

    const { refs, reason } = await judgeUntilDone(token, cookie);
    expect(refs).toHaveLength(3);
    expect(reason).toBe('seen_all');

    const done = await next(token, cookie);
    expect(done).toEqual({ done: true, reason: 'seen_all', progress: { judged: 3, total: 3, target: 1 } });
  });

  // --- prefetch (plan-queue-ui §6.1) ---------------------------------------

  describe('ahead=1', () => {
    async function nextAhead(token: string, cookie: string): Promise<NextResponse> {
      const res = await get(`/api/r/${token}/next?ahead=1`, cookie);
      expect(res.status).toBe(200);
      return (await res.json()) as NextResponse;
    }

    it('leaves next unchanged without it', async () => {
      const { token } = await seedQueue({ id: 'q_plain', refs: ['s001', 's002'], texts: [], order: 'fixed' });
      const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });
      const served = await next(token, cookie);
      expect(served).not.toHaveProperty('upcoming');
    });

    it('names the card after this one under fixed order, and null on the last', async () => {
      const { token, cards } = await seedQueue({
        id: 'q_ahead',
        refs: ['s001', 's002', 's003'],
        texts: [],
        order: 'fixed',
      });
      const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });

      const first = await nextAhead(token, cookie);
      if (first.done) throw new Error('expected a card');
      expect(first.card.id).toBe(cards[0]?.id);
      expect(first.upcoming?.id).toBe(cards[1]?.id);
      expect(first.upcoming?.items[0]?.media_url).toMatch(/\/media\//);

      // judge?ahead=1 answers with the next card and its successor in one trip
      const judged = await post(`/api/r/${token}/judge?ahead=1`, { card_id: first.card.id, verdict: 'accept' }, cookie);
      const body = (await judged.json()) as { progress: unknown; next: NextResponse };
      expect(body.progress).toEqual({ judged: 1, total: 3, target: null });
      if (body.next.done) throw new Error('expected a card');
      expect(body.next.card.id).toBe(cards[1]?.id);
      expect(body.next.upcoming?.id).toBe(cards[2]?.id);

      await post(`/api/r/${token}/judge`, { card_id: cards[1]?.id, verdict: 'reject' }, cookie);
      const last = await nextAhead(token, cookie);
      if (last.done) throw new Error('expected the last card');
      expect(last.card.id).toBe(cards[2]?.id);
      expect(last.upcoming).toBeNull();

      const end = await post(`/api/r/${token}/judge?ahead=1`, { card_id: cards[2]?.id, verdict: 'skip' }, cookie);
      expect(((await end.json()) as { next: NextResponse }).next).toEqual({
        done: true,
        reason: 'seen_all',
        progress: { judged: 3, total: 3, target: null },
      });
    });

    it('under coverage order, upcoming is never the current card and prefer wins a tie', async () => {
      const refs = ['s001', 's002', 's003', 's004'];
      const { token } = await seedQueue({ id: 'q_cov', refs, texts: [], order: 'coverage' });
      const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });

      const seen: string[] = [];
      let served = await nextAhead(token, cookie);
      while (!served.done) {
        expect(served.upcoming?.id).not.toBe(served.card.id);
        seen.push(served.card.id);
        const hint = served.upcoming;
        const res = await post(
          `/api/r/${token}/judge?ahead=1${hint ? `&prefer=${hint.id}` : ''}`,
          { card_id: served.card.id, verdict: 'accept' },
          cookie,
        );
        const next = ((await res.json()) as { next: NextResponse }).next;
        // every card is at zero judgments from others, so the hint is always
        // as good as any other card: the server serves exactly it
        if (hint) {
          if (next.done) throw new Error('expected the hinted card');
          expect(next.card.id).toBe(hint.id);
        } else {
          expect(next.done).toBe(true);
        }
        served = next;
      }
      expect(new Set(seen).size).toBe(refs.length);
    });

    it('does not let prefer jump a card that has fewer judgments', async () => {
      const { token, cards } = await seedQueue({ id: 'q_pref', refs: ['s001', 's002'], texts: [], order: 'coverage' });
      const other = await join(token, { name: 'Bo', email: 'bo@example.com' });
      await post(`/api/r/${token}/judge`, { card_id: cards[0]?.id, verdict: 'accept' }, other.cookie);

      const { cookie } = await join(token, { name: 'Ana', email: 'ana@example.com' });
      const res = await get(`/api/r/${token}/next?ahead=1`, cookie);
      const served = (await res.json()) as NextResponse;
      if (served.done) throw new Error('expected a card');
      expect(served.card.id).toBe(cards[1]?.id);

      const store2 = await store.nextCardFor('q_pref', 'nobody', 'coverage', { prefer: cards[0]?.id ?? '' });
      expect(store2?.id).toBe(cards[1]?.id);
    });
  });
});
