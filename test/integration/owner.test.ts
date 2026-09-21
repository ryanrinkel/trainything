/**
 * Owner API, in process (plan §7 "Integration"): a real SQLite store on
 * `:memory:`, a real blob store in a temp directory, a fake tunnel, and the
 * real fixtures under test/fixtures.
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../../src/core/ids.js';
import type {
  AddCardsResponse,
  CreateQueueResponse,
  Item,
  JoinResponse,
  NextResponse,
  PatchQueueResponse,
  Queue,
  QueueListEntry,
  QueueStatusResponse,
  ReopenResponse,
  ResultsDocument,
  ReviewerQueueMeta,
  ShareResponse,
  Verdict,
} from '../../src/core/model.js';
import { buildResults, renderResults } from '../../src/core/results/index.js';
import { DiskBlobStore } from '../../src/infra/disk-blobs.js';
import { SqliteStore } from '../../src/infra/sqlite-store.js';
import { createApp } from '../../src/server/app.js';
import { FakeTunnel } from '../helpers/fake-tunnel.js';
import { hasPythonZipfile, readZipEntries } from '../helpers/zip-reader.js';

/** A reader nobody here wrote; absent on a machine without python3. */
const PYTHON = hasPythonZipfile();

const TOKEN = 'owner-token-for-tests';
const LOCAL_URL = 'http://127.0.0.1:4747';
const FIXTURES = fileURLToPath(new URL('../fixtures', import.meta.url));

describe('owner routes', () => {
  let dir: string;
  let blobsDir: string;
  let store: SqliteStore;
  let blobs: DiskBlobStore;
  let tunnel: FakeTunnel;
  let app: Hono;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'tt-owner-'));
    blobsDir = path.join(dir, 'blobs');
    store = new SqliteStore(':memory:');
    blobs = new DiskBlobStore(blobsDir);
    tunnel = new FakeTunnel();
    app = createApp({
      store,
      blobs,
      tunnel,
      ownerToken: TOKEN,
      cookieSecret: 'cookie-secret-for-tests',
      uiDir: null,
      version: '0.0.1-test',
      localUrl: LOCAL_URL,
    });
  });

  afterEach(async () => {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });

  // --- helpers -------------------------------------------------------------

  const req = async (pathname: string, init: RequestInit = {}): Promise<Response> =>
    app.request(pathname, {
      ...init,
      headers: { Authorization: `Bearer ${TOKEN}`, ...(init.headers as Record<string, string> | undefined) },
    });

  const post = (pathname: string, body?: unknown): Promise<Response> =>
    req(pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const createQueue = async (config: Record<string, unknown> = {}): Promise<CreateQueueResponse> => {
    const res = await post('/api/queues', { title: 'Batch 07 sprites', ...config });
    expect(res.status).toBe(201);
    return (await res.json()) as CreateQueueResponse;
  };

  const addPaths = async (id: string, paths: string[]): Promise<Response> =>
    post(`/api/queues/${id}/cards`, { paths, cwd: FIXTURES });

  const patch = (pathname: string, body: unknown): Promise<Response> =>
    req(pathname, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  /** A real reviewer with a real cookie, for the routes that need one. */
  const joinAs = async (token: string, name: string): Promise<string> => {
    const res = await app.request(`/api/r/${token}/join`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, email: `${name}@example.com` }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as JoinResponse).reviewer.id).toBeTruthy();
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };

  const judge = async (queueId: string, cardId: string, reviewerId: string, verdict: Verdict): Promise<void> => {
    await store.upsertReviewer({
      id: reviewerId,
      queue_id: queueId,
      name: reviewerId,
      email: `${reviewerId}@example.com`,
      email_hash: `hash_${reviewerId}`,
      created_at: '2026-09-09T10:00:00.000Z',
    });
    await store.insertJudgment({
      id: newId('j'),
      card_id: cardId,
      reviewer_id: reviewerId,
      verdict,
      note: verdict === 'reject' ? 'hair went orange again' : null,
      ms: 1200,
      created_at: '2026-09-09T10:01:00.000Z',
    });
  };

  // --- create --------------------------------------------------------------

  it('creates a queue with the design §8.8 defaults', async () => {
    const body = await createQueue();
    expect(body.queue_id).toMatch(/^q_/);
    expect(body.queue.share_token).toBeTruthy();
    expect(body.local_url).toBe(`${LOCAL_URL}/r/${body.queue.share_token}`);
    expect(body.share_url).toBeNull();
    expect(body.queue).toMatchObject({
      owner_id: 'local',
      title: 'Batch 07 sprites',
      intro: null,
      mode: 'single',
      feedback: 'optional',
      identity: 'name_email',
      order: 'coverage',
      completion: {},
      prompt: null,
      target: null,
      status: 'open',
      closed_at: null,
      project: path.basename(process.cwd()),
    });
  });

  it('names the link after the title, and suffixes a second queue with the same title', async () => {
    const first = await createQueue();
    expect(first.queue.share_token).toBe('batch-07-sprites');
    expect(first.local_url).toBe(`${LOCAL_URL}/r/batch-07-sprites`);

    const second = await createQueue();
    expect(second.queue.share_token).toBe('batch-07-sprites-2');

    const third = await createQueue({ title: 'Q1' });
    expect(third.queue.share_token).toBe('queue');
  });

  it('takes an explicit slug, refuses a taken one with 409, and mints a token for "random"', async () => {
    const named = await createQueue({ slug: 'Jarvis Visualizer' });
    expect(named.queue.share_token).toBe('jarvis-visualizer');

    const clash = await post('/api/queues', { title: 'Other', slug: 'jarvis-visualizer' });
    expect(clash.status).toBe(409);
    expect(((await clash.json()) as { error: string }).error).toBe('link name already taken: jarvis-visualizer');

    const bad = await post('/api/queues', { title: 'Other', slug: 'ab' });
    expect(bad.status).toBe(400);

    const random = await createQueue({ slug: 'random' });
    expect(random.queue.share_token).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('resolves every owner route by slug as well as by id', async () => {
    const created = await createQueue({ slug: 'jarvis-visualizer' });
    const byId = (await (await req(`/api/queues/${created.queue_id}`)).json()) as { queue: Queue };
    const bySlug = (await (await req('/api/queues/jarvis-visualizer')).json()) as { queue: Queue };
    expect(bySlug.queue.id).toBe(byId.queue.id);
    expect((await req('/api/queues/jarvis-visualizer/status')).status).toBe(200);
    expect((await req('/api/queues/no-such-name/status')).status).toBe(404);
  });

  it('honours an explicit config', async () => {
    const body = await createQueue({
      intro: 'Reject anything off-model.',
      mode: 'pair',
      feedback: 'on_reject',
      identity: 'anonymous',
      order: 'fixed',
      completion: { min_reviews_per_card: 2 },
      project: 'vn-sprites',
    });
    expect(body.queue).toMatchObject({
      intro: 'Reject anything off-model.',
      mode: 'pair',
      feedback: 'on_reject',
      identity: 'anonymous',
      order: 'fixed',
      completion: { min_reviews_per_card: 2 },
      project: 'vn-sprites',
    });
  });

  it('stores the default prompt and the soft target', async () => {
    const body = await createQueue({ prompt: 'Does the hair match the reference?', target: 20 });
    expect(body.queue).toMatchObject({ prompt: 'Does the hair match the reference?', target: 20 });

    // Not just echoed from the request: the row carries them.
    const stored = await store.getQueue(body.queue_id);
    expect(stored?.prompt).toBe('Does the hair match the reference?');
    expect(stored?.target).toBe(20);
  });

  it('400s a target of 0 and a blank prompt', async () => {
    for (const config of [{ target: 0 }, { target: -1 }, { target: 1.5 }, { prompt: '   ' }]) {
      const res = await post('/api/queues', { title: 'Batch 07 sprites', ...config });
      expect(res.status, JSON.stringify(config)).toBe(400);
      expect(await res.json()).toHaveProperty('error');
    }
  });

  it('400s a create without a title', async () => {
    const res = await post('/api/queues', {});
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty('error');
  });

  it('starts a tunnel at create when public is true', async () => {
    const body = await createQueue({ public: true });
    expect(tunnel.starts).toBe(1);
    expect(tunnel.lastLocalUrl).toBe(LOCAL_URL);
    expect(body.share_url).toBe(`https://fake.trycloudflare.com/r/${body.queue.share_token}`);
  });

  // --- list / get ----------------------------------------------------------

  it('lists queues, filters by project, and reports done', async () => {
    const a = await createQueue({ project: 'vn-sprites', title: 'Sprites' });
    const b = await createQueue({ project: 'rp-lines', title: 'Lines' });

    const all = (await (await req('/api/queues')).json()) as QueueListEntry[];
    expect(all.map((q) => q.queue_id).sort()).toEqual([a.queue_id, b.queue_id].sort());
    expect(all.every((q) => q.progress.done === false)).toBe(true);

    const filtered = (await (await req('/api/queues?project=rp-lines')).json()) as QueueListEntry[];
    expect(filtered).toHaveLength(1);
    expect(filtered[0]).toMatchObject({ queue_id: b.queue_id, title: 'Lines', project: 'rp-lines' });

    await post(`/api/queues/${a.queue_id}/close`);
    const after = (await (await req('/api/queues?project=vn-sprites')).json()) as QueueListEntry[];
    expect(after[0]?.progress.done).toBe(true);
    expect(after[0]?.status).toBe('closed');
  });

  it('reports done from min_reviews_per_card, not just from closed', async () => {
    const { queue_id } = await createQueue({ completion: { min_reviews_per_card: 1 } });
    await addPaths(queue_id, ['sprites']);
    const cards = await store.cardsForQueue(queue_id);
    for (const card of cards) await judge(queue_id, card.id, 'rv_1', 'accept');

    const listed = (await (await req('/api/queues')).json()) as QueueListEntry[];
    expect(listed[0]?.progress.done).toBe(true);
    const status = (await (await req(`/api/queues/${queue_id}/status`)).json()) as QueueStatusResponse;
    expect(status.reason).toBe('min_reviews');
  });

  it('reports contested cards and the last activity in the list', async () => {
    const { queue_id } = await createQueue();
    await addPaths(queue_id, ['sprites']);

    const before = (await (await req('/api/queues')).json()) as QueueListEntry[];
    expect(before[0]?.progress).toEqual({ cards: 12, judged: 0, reviewers: 0, contested: 0, done: false });
    expect(before[0]?.last_activity_at, 'nobody has arrived yet').toBeNull();

    const cards = await store.cardsForQueue(queue_id);
    await judge(queue_id, cards[0]?.id ?? '', 'rv_ana', 'accept');
    await judge(queue_id, cards[0]?.id ?? '', 'rv_bo', 'reject');

    const judged = (await (await req('/api/queues')).json()) as QueueListEntry[];
    expect(judged[0]?.progress).toMatchObject({ judged: 1, reviewers: 2, contested: 1 });
    expect(judged[0]?.last_activity_at).toBe('2026-09-09T10:01:00.000Z');

    // A reviewer who comes back and judges nothing is still activity.
    await store.touchReviewer('rv_ana', '2026-09-09T11:30:00.000Z');
    const visited = (await (await req('/api/queues')).json()) as QueueListEntry[];
    expect(visited[0]?.last_activity_at).toBe('2026-09-09T11:30:00.000Z');
  });

  it('gets one queue with its urls', async () => {
    const created = await createQueue();
    const res = await req(`/api/queues/${created.queue_id}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { queue: Queue; local_url: string; share_url: string | null };
    expect(body.queue.id).toBe(created.queue_id);
    expect(body.local_url).toBe(`${LOCAL_URL}/r/${created.queue.share_token}`);
    expect(body.share_url).toBeNull();
  });

  it('404s an unknown queue', async () => {
    const res = await req('/api/queues/q_nope/status');
    expect(res.status).toBe(404);
  });

  // --- add cards -----------------------------------------------------------

  it('adds a folder of sprites and appends on a second add', async () => {
    const { queue_id } = await createQueue();

    const first = await addPaths(queue_id, ['sprites']);
    expect(first.status).toBe(200);
    expect((await first.json()) as AddCardsResponse).toEqual({ added: 12, total: 12, warnings: [] });

    const second = await addPaths(queue_id, ['sprites']);
    expect((await second.json()) as AddCardsResponse).toMatchObject({ added: 12, total: 24 });

    const cards = await store.cardsForQueue(queue_id);
    expect(cards).toHaveLength(24);
    expect(cards.map((c) => c.position)).toEqual([...Array(24).keys()]);
    expect(cards[0]?.ref).toBe('s001.png');
    expect(cards[0]?.items[0]).toMatchObject({ kind: 'image', mime: 'image/png', width: 64, height: 64 });
  });

  it('picks up an items.jsonl sidecar', async () => {
    const { queue_id } = await createQueue();
    const res = await addPaths(queue_id, ['sprites-sidecar']);
    expect((await res.json()) as AddCardsResponse).toMatchObject({ added: 3, total: 3 });

    const cards = await store.cardsForQueue(queue_id);
    expect(cards.map((c) => c.ref)).toEqual(['mira-hair-01', 'mira-hair-02', 'mira-hair-03']);
    expect(cards.map((c) => c.prompt)).toEqual(['Is the hair red?', 'Is the hair red?', 'Is the scarf green?']);
    expect(cards[0]?.meta).toEqual({ seed: 101 });
  });

  it('adds from a JSONL manifest, resolving srcs against the manifest directory', async () => {
    const { queue_id } = await createQueue();
    const res = await post(`/api/queues/${queue_id}/cards`, { manifest: 'candidates.jsonl', cwd: FIXTURES });
    expect((await res.json()) as AddCardsResponse).toMatchObject({ added: 12, total: 12 });

    const cards = await store.cardsForQueue(queue_id);
    const image = cards.find((c) => c.ref === 'img-01');
    expect(image?.items[0]).toMatchObject({ kind: 'image', mime: 'image/png' });
    expect(image?.items[0]?.blob_sha).toBeTruthy();
    expect(await blobs.has(image?.items[0]?.blob_sha ?? '')).toBe(true);

    const text = cards.find((c) => c.ref === 'l0001');
    expect(text?.items[0]?.text).toContain('You always say that');
    expect(text?.items[0]?.blob_sha).toBeNull();
  });

  it('adds inline cards', async () => {
    const { queue_id } = await createQueue();
    const res = await post(`/api/queues/${queue_id}/cards`, {
      cards: [
        { ref: 'l0311', kind: 'text', text: '"You always say that," Ellis muttered.' },
        { ref: 'l0312', kind: 'text', text: 'The rain had not stopped.', prompt: 'In voice?' },
      ],
    });
    expect((await res.json()) as AddCardsResponse).toMatchObject({ added: 2, total: 2 });
    const cards = await store.cardsForQueue(queue_id);
    expect(cards.map((c) => c.ref)).toEqual(['l0311', 'l0312']);
    expect(cards[1]?.prompt).toBe('In voice?');
  });

  it('400s a path that does not exist, naming it', async () => {
    const { queue_id } = await createQueue();
    const res = await addPaths(queue_id, ['nope/missing.png']);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('missing.png');
  });

  it('400s an add to a closed queue', async () => {
    const { queue_id } = await createQueue();
    await post(`/api/queues/${queue_id}/close`);
    const res = await addPaths(queue_id, ['sprites']);
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toMatchObject({ error: expect.stringContaining('closed') });
  });

  // --- status --------------------------------------------------------------

  it('reports status, coverage and contested cards', async () => {
    const { queue_id, queue } = await createQueue();
    await addPaths(queue_id, ['sprites']);
    const cards = await store.cardsForQueue(queue_id);
    const [c1, c2] = cards;

    // c1: two reviewers disagree → contested. c2: one accept.
    await judge(queue_id, c1?.id ?? '', 'rv_ana', 'accept');
    await judge(queue_id, c1?.id ?? '', 'rv_bo', 'reject');
    await judge(queue_id, c2?.id ?? '', 'rv_ana', 'accept');

    const status = (await (await req(`/api/queues/${queue_id}/status`)).json()) as QueueStatusResponse;
    expect(status).toEqual({
      queue_id,
      status: 'open',
      cards: 12,
      judged: 2,
      judgments: 3,
      reviewers: 2,
      coverage: 0.25,
      min_per_card: 0,
      done: false,
      reason: null,
      contested: 1,
      share_url: null,
      local_url: `${LOCAL_URL}/r/${queue.share_token}`,
    });
  });

  // --- share / close -------------------------------------------------------

  it('shares a queue and only reports changed when the url changes', async () => {
    const created = await createQueue();
    const first = (await (await post(`/api/queues/${created.queue_id}/share`)).json()) as ShareResponse;
    expect(first).toEqual({
      share_url: `https://fake.trycloudflare.com/r/${created.queue.share_token}`,
      changed: false,
    });

    const second = (await (await post(`/api/queues/${created.queue_id}/share`)).json()) as ShareResponse;
    expect(second.changed).toBe(false);

    tunnel.setUrl('https://other.trycloudflare.com');
    const third = (await (await post(`/api/queues/${created.queue_id}/share`)).json()) as ShareResponse;
    expect(third).toEqual({
      share_url: `https://other.trycloudflare.com/r/${created.queue.share_token}`,
      changed: true,
    });

    const status = (await (await req(`/api/queues/${created.queue_id}/status`)).json()) as QueueStatusResponse;
    expect(status.share_url).toBe(third.share_url);
    expect((await store.getQueue(created.queue_id))?.public_url).toBe(third.share_url);
  });

  it('renames the link on share, killing the old path', async () => {
    const created = await createQueue({ slug: 'jarvis-visualizer' });
    expect((await app.request('/api/r/jarvis-visualizer')).status).toBe(200);

    const renamed = (await (await post(`/api/queues/${created.queue_id}/share`, { slug: 'emotion-clips' })).json()) as ShareResponse;
    expect(renamed).toEqual({ share_url: 'https://fake.trycloudflare.com/r/emotion-clips', changed: false });
    expect((await app.request('/api/r/emotion-clips')).status).toBe(200);
    expect((await app.request('/api/r/jarvis-visualizer')).status).toBe(404);
    // the new name is the handle from here on
    expect((await req('/api/queues/emotion-clips/status')).status).toBe(200);

    // a second rename reports the earlier public link as dead
    const again = (await (await post(`/api/queues/emotion-clips/share`, { slug: 'clips-v2' })).json()) as ShareResponse;
    expect(again).toEqual({ share_url: 'https://fake.trycloudflare.com/r/clips-v2', changed: true });

    // sharing under the current name is a no-op rename
    const same = (await (await post(`/api/queues/clips-v2/share`, { slug: 'clips-v2' })).json()) as ShareResponse;
    expect(same.changed).toBe(false);

    // and a name another queue holds is refused
    await createQueue({ slug: 'taken-name' });
    expect((await post(`/api/queues/clips-v2/share`, { slug: 'taken-name' })).status).toBe(409);
  });

  it('reports changed after a daemon restart (new app, same store, new tunnel url)', async () => {
    const created = await createQueue();
    await post(`/api/queues/${created.queue_id}/share`);

    // A restart: fresh process state, fresh tunnel with a new random URL, same database.
    const restarted = new FakeTunnel();
    restarted.setUrl('https://after-restart.trycloudflare.com');
    const again = createApp({
      store,
      blobs,
      tunnel: restarted,
      ownerToken: TOKEN,
      cookieSecret: 'cookie-secret-for-tests',
      uiDir: null,
      version: '0.0.1-test',
      localUrl: LOCAL_URL,
    });
    const res = await again.request(`/api/queues/${created.queue_id}/share`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    const body = (await res.json()) as ShareResponse;
    expect(body).toEqual({
      share_url: `https://after-restart.trycloudflare.com/r/${created.queue.share_token}`,
      changed: true,
    });
  });

  it('501s share when no tunnel provider is configured', async () => {
    const bare = createApp({
      store,
      blobs,
      tunnel: null,
      ownerToken: TOKEN,
      cookieSecret: 'cookie-secret-for-tests',
      uiDir: null,
      version: '0.0.1-test',
      localUrl: LOCAL_URL,
    });
    const created = await createQueue();
    const res = await bare.request(`/api/queues/${created.queue_id}/share`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(501);
    expect(await res.json()).toEqual({ error: 'no tunnel provider configured' });
  });

  it('closes idempotently', async () => {
    const { queue_id } = await createQueue();
    const first = (await (await post(`/api/queues/${queue_id}/close`)).json()) as { closed_at: string };
    expect(first.closed_at).toBeTruthy();
    const second = (await (await post(`/api/queues/${queue_id}/close`)).json()) as { closed_at: string };
    expect(second.closed_at).toBe(first.closed_at);
  });

  it('reopens a closed queue: cards are served again and can be added again', async () => {
    const created = await createQueue();
    const id = created.queue_id;
    const token = created.queue.share_token ?? '';
    await addPaths(id, ['sprites']);
    const cookie = await joinAs(token, 'ana');
    const next = async (): Promise<NextResponse> =>
      (await (await app.request(`/api/r/${token}/next`, { headers: { Cookie: cookie } })).json()) as NextResponse;

    expect((await next()).done).toBe(false);

    const closed = (await (await post(`/api/queues/${id}/close`)).json()) as { closed_at: string; queue: Queue };
    expect(closed.closed_at).toBeTruthy();
    // The row travels with it now, so the dashboard can re-render (plan §12 D2).
    expect(closed.queue).toMatchObject({ id, status: 'closed', closed_at: closed.closed_at });
    expect(await next()).toMatchObject({ done: true, reason: 'closed' });
    expect((await addPaths(id, ['sprites'])).status).toBe(400);

    const reopened = (await (await post(`/api/queues/${id}/reopen`)).json()) as ReopenResponse;
    expect(reopened.queue).toMatchObject({ id, status: 'open', closed_at: null });
    expect((await next()).done).toBe(false);
    expect((await addPaths(id, ['sprites'])).status).toBe(200);

    // Idempotent, and it 404s a queue that is not there.
    const again = (await (await post(`/api/queues/${id}/reopen`)).json()) as ReopenResponse;
    expect(again.queue).toMatchObject({ status: 'open', closed_at: null });
    expect((await post('/api/queues/q_nope/reopen')).status).toBe(404);
  });

  // --- results -------------------------------------------------------------

  const localDoc = async (queueId: string, relative: boolean): Promise<ResultsDocument> => {
    const queue = await store.getQueue(queueId);
    if (queue === undefined) throw new Error('missing queue');
    const itemSrc = (item: Item): string | null => {
      if (item.blob_sha === null) return null;
      return relative ? `blobs/${item.blob_sha}.png` : blobs.localPath(item.blob_sha);
    };
    return buildResults({
      queue,
      cards: await store.cardsForQueue(queueId),
      judgments: await store.judgmentsForQueue(queueId),
      reviewers: await store.reviewersForQueue(queueId),
      itemSrc,
    });
  };

  it('renders results.json inline with absolute srcs that exist', async () => {
    const { queue_id } = await createQueue();
    await addPaths(queue_id, ['sprites']);
    const cards = await store.cardsForQueue(queue_id);
    await judge(queue_id, cards[0]?.id ?? '', 'rv_ana', 'reject');

    const res = await req(`/api/queues/${queue_id}/results`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    const doc = JSON.parse(await res.text()) as ResultsDocument;

    expect(doc.trainything).toBe('1');
    expect(doc.summary.cards).toBe(12);
    expect(doc.summary.reject).toBe(1);
    const src = doc.cards[0]?.items[0]?.src ?? '';
    expect(path.isAbsolute(src)).toBe(true);
    expect(src.startsWith(blobsDir)).toBe(true);
    await expect(stat(src)).resolves.toBeTruthy();
  });

  it('writes results.json to --out with relative srcs and copies the blobs', async () => {
    const { queue_id } = await createQueue();
    await addPaths(queue_id, ['sprites']);

    const outDir = path.join(dir, 'out', 'nested');
    const outFile = path.join(outDir, 'results.json');
    const res = await req(`/api/queues/${queue_id}/results?out=${encodeURIComponent(outFile)}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { path: string; bytes: number; format: string };
    expect(body).toMatchObject({ path: outFile, format: 'json' });
    expect(body.bytes).toBeGreaterThan(0);

    const written = JSON.parse(await readFile(outFile, 'utf8')) as ResultsDocument;
    const stored = (await store.cardsForQueue(queue_id))[0]?.items[0];
    expect(written.cards[0]?.items[0]?.src).toBe(`blobs/${stored?.blob_sha}.png`);

    const copied = await readdir(path.join(outDir, 'blobs'));
    expect(copied).toHaveLength(12);
    for (const name of copied) expect(name.endsWith('.png')).toBe(true);

    // Idempotent: a second write skips blobs that are already there.
    const again = await req(`/api/queues/${queue_id}/results?out=${encodeURIComponent(outFile)}`);
    expect(again.status).toBe(200);
    expect(await readdir(path.join(outDir, 'blobs'))).toHaveLength(12);
  });

  it('resolves a relative --out against the request cwd', async () => {
    const { queue_id } = await createQueue();
    await addPaths(queue_id, ['sprites']);
    const res = await req(
      `/api/queues/${queue_id}/results?format=summary&out=sub/summary.md&cwd=${encodeURIComponent(dir)}`,
    );
    const body = (await res.json()) as { path: string; format: string };
    expect(body.path).toBe(path.join(dir, 'sub', 'summary.md'));
    expect(body.format).toBe('summary');
    await expect(readFile(body.path, 'utf8')).resolves.toContain('Batch 07 sprites');
    // Only the canonical document carries relative blob paths.
    await expect(stat(path.join(dir, 'sub', 'blobs'))).rejects.toThrow();
  });

  it('renders labels, preferences and summary exactly as core does', async () => {
    const { queue_id } = await createQueue();
    await addPaths(queue_id, ['sprites']);
    const cards = await store.cardsForQueue(queue_id);
    await judge(queue_id, cards[0]?.id ?? '', 'rv_ana', 'reject');
    await judge(queue_id, cards[1]?.id ?? '', 'rv_ana', 'accept');
    await judge(queue_id, cards[1]?.id ?? '', 'rv_bo', 'reject');

    const doc = await localDoc(queue_id, false);

    for (const format of ['labels', 'preferences', 'summary'] as const) {
      const res = await req(`/api/queues/${queue_id}/results?format=${format}`);
      expect(res.status).toBe(200);
      const expected = renderResults(doc, format);
      expect(await res.text()).toBe(expected.body);
      expect(res.headers.get('content-type')).toContain(expected.contentType.split(';')[0] ?? '');
    }

    const summary = await (await req(`/api/queues/${queue_id}/results?format=summary`)).text();
    expect(summary).toContain('12 cards');
    expect(summary).toContain('hair went orange again');

    const labels = await (await req(`/api/queues/${queue_id}/results?format=labels`)).text();
    const lines = labels.trim().split('\n').map((l) => JSON.parse(l) as { ref: string; verdict: string });
    expect(lines).toHaveLength(12);
    expect(lines[0]?.verdict).toBe('reject');
    expect(lines[1]?.verdict).toBe('contested');
  });

  it('includes contested pairs only when asked', async () => {
    const { queue_id } = await createQueue({ mode: 'pair' });
    await post(`/api/queues/${queue_id}/cards`, {
      cards: [
        {
          ref: 'p01',
          prompt: 'Which is more on-model?',
          items: [
            { kind: 'text', text: 'A', ref: 'a' },
            { kind: 'text', text: 'B', ref: 'b' },
          ],
        },
      ],
    });
    const cards = await store.cardsForQueue(queue_id);
    await judge(queue_id, cards[0]?.id ?? '', 'rv_ana', 'a');
    await judge(queue_id, cards[0]?.id ?? '', 'rv_bo', 'b');

    const plain = await (await req(`/api/queues/${queue_id}/results?format=preferences`)).text();
    expect(plain.trim()).toBe('');

    const withContested = await (
      await req(`/api/queues/${queue_id}/results?format=preferences&include_contested=1`)
    ).text();
    const line = JSON.parse(withContested.trim()) as { ref: string; contested?: boolean };
    expect(line).toMatchObject({ ref: 'p01', contested: true });
  });

  it('400s an unknown results format', async () => {
    const { queue_id } = await createQueue();
    const res = await req(`/api/queues/${queue_id}/results?format=csv`);
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toMatchObject({ error: expect.stringContaining('csv') });
  });

  it('names a downloaded file after the link, only when download is asked for', async () => {
    const { queue_id } = await createQueue({ slug: 'jarvis-visualizer' });
    await addPaths(queue_id, ['sprites']);

    const plain = await req(`/api/queues/${queue_id}/results?format=labels`);
    expect(plain.headers.get('content-disposition'), 'the CLI reads this body').toBeNull();

    for (const [format, filename] of [
      ['json', 'results.json'],
      ['labels', 'labels.jsonl'],
      ['preferences', 'preferences.jsonl'],
      ['summary', 'summary.md'],
    ] as const) {
      const res = await req(`/api/queues/${queue_id}/results?format=${format}&download=1`);
      expect(res.status, format).toBe(200);
      expect(res.headers.get('content-disposition'), format).toBe(
        `attachment; filename="jarvis-visualizer-${filename}"`,
      );
    }

    // Writing to --out answers with the path, so there is nothing to attach.
    const outFile = path.join(dir, 'out', 'results.json');
    const written = await req(
      `/api/queues/${queue_id}/results?download=1&out=${encodeURIComponent(outFile)}`,
    );
    expect(written.headers.get('content-disposition')).toBeNull();
    expect((await written.json()) as { path: string }).toMatchObject({ path: outFile });
  });

  it('bundles results.json and every referenced blob into one zip', async () => {
    const created = await createQueue();
    const id = created.queue_id;
    // Twice: 24 cards over the same 12 images, so the zip must deduplicate.
    await addPaths(id, ['sprites']);
    await addPaths(id, ['sprites']);
    const cards = await store.cardsForQueue(id);
    await judge(id, cards[0]?.id ?? '', 'rv_ana', 'reject');

    const res = await req(`/api/queues/${id}/results/bundle.zip`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="batch-07-sprites-results.zip"');

    const zip = Buffer.from(await res.arrayBuffer());
    const entries = readZipEntries(zip);
    expect(entries.map((e) => e.name)[0]).toBe('results.json');
    expect(entries).toHaveLength(13);

    // The document is exactly what `--out` writes: relative blob srcs…
    const doc = JSON.parse(entries[0]?.body.toString('utf8') ?? '') as ResultsDocument;
    expect(doc.summary).toMatchObject({ cards: 24, reject: 1 });
    const names = new Set(entries.map((e) => e.name));
    for (const card of doc.cards) {
      for (const item of card.items) {
        expect(item.src).toMatch(/^blobs\/[0-9a-f]{64}\.png$/);
        expect(names.has(item.src ?? ''), item.src ?? '').toBe(true);
      }
    }

    // …and the bytes behind each one are the blob's own.
    const sha = cards[0]?.items[0]?.blob_sha ?? '';
    const stored = await blobs.read(sha);
    const entry = entries.find((e) => e.name === `blobs/${sha}.png`);
    expect(new Uint8Array(entry?.body ?? Buffer.alloc(0))).toEqual(stored);

    expect((await req('/api/queues/q_nope/results/bundle.zip')).status).toBe(404);
  });

  it.skipIf(!PYTHON)('writes a bundle python can open', async () => {
    const { queue_id } = await createQueue();
    await addPaths(queue_id, ['sprites']);
    const res = await req(`/api/queues/${queue_id}/results/bundle.zip`);
    const file = path.join(dir, 'bundle.zip');
    await writeFile(file, Buffer.from(await res.arrayBuffer()));

    execFileSync('python3', ['-m', 'zipfile', '-t', file], { stdio: 'pipe' });
    execFileSync('python3', ['-m', 'zipfile', '-e', file, path.join(dir, 'unzipped')], { stdio: 'pipe' });

    const doc = JSON.parse(await readFile(path.join(dir, 'unzipped', 'results.json'), 'utf8')) as ResultsDocument;
    expect(doc.summary.cards).toBe(12);
    expect(await readdir(path.join(dir, 'unzipped', 'blobs'))).toHaveLength(12);
    const src = doc.cards[0]?.items[0]?.src ?? '';
    expect(new Uint8Array(await readFile(path.join(dir, 'unzipped', src)))).toEqual(
      new Uint8Array(await readFile(path.join(FIXTURES, 'sprites', 's001.png'))),
    );
  });

  // --- patch ---------------------------------------------------------------

  it('patches every setting the dashboard offers', async () => {
    const created = await createQueue({ intro: 'Old intro.', prompt: 'Old?', target: 10 });
    const id = created.queue_id;

    const res = await patch(`/api/queues/${id}`, {
      title: 'Batch 08 sprites',
      intro: 'Reject anything off-model.',
      prompt: 'Does the hair match the reference?',
      feedback: 'required',
      identity: 'anonymous',
      target: 20,
      completion: { min_reviews_per_card: 3, deadline: '2026-10-01T00:00:00.000Z' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as PatchQueueResponse;
    expect(body.queue).toMatchObject({
      id,
      title: 'Batch 08 sprites',
      intro: 'Reject anything off-model.',
      prompt: 'Does the hair match the reference?',
      feedback: 'required',
      identity: 'anonymous',
      target: 20,
      completion: { min_reviews_per_card: 3, deadline: '2026-10-01T00:00:00.000Z' },
    });
    expect(body.link_changed).toBe(false);
    expect(body.local_url).toBe(`${LOCAL_URL}/r/batch-07-sprites`);
    expect(body.share_url).toBeNull();
    // The row, not just the echo.
    expect(await store.getQueue(id)).toMatchObject({ title: 'Batch 08 sprites', target: 20 });

    // null clears the nullable ones; `{}` clears both thresholds.
    const cleared = (await (
      await patch(`/api/queues/${id}`, { intro: null, prompt: null, target: null, completion: {} })
    ).json()) as PatchQueueResponse;
    expect(cleared.queue).toMatchObject({ intro: null, prompt: null, target: null, completion: {} });

    // An empty patch is a 200 no-op.
    const noop = (await (await patch(`/api/queues/${id}`, {})).json()) as PatchQueueResponse;
    expect(noop.queue).toEqual(cleared.queue);
    expect(noop.link_changed).toBe(false);
  });

  it('400s status, public, project, any other unknown key, and a bad value', async () => {
    const { queue_id } = await createQueue();
    for (const body of [{ status: 'closed' }, { public: true }, { project: 'other' }, { colour: 'red' }]) {
      const res = await patch(`/api/queues/${queue_id}`, body);
      const key = Object.keys(body)[0] ?? '';
      expect(res.status, key).toBe(400);
      // The message has to name the key, or nobody can fix the request.
      expect(((await res.json()) as { error: string }).error, key).toContain(key);
    }

    for (const body of [{ title: '' }, { target: 0 }, { prompt: '   ' }, { feedback: 'sometimes' }, { completion: { nope: 1 } }]) {
      const res = await patch(`/api/queues/${queue_id}`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it('locks mode and order once the queue has cards', async () => {
    const created = await createQueue();
    const id = created.queue_id;

    // No cards: the queue has no judgments to reinterpret.
    const allowed = (await (await patch(`/api/queues/${id}`, { mode: 'pair', order: 'fixed' })).json()) as PatchQueueResponse;
    expect(allowed.queue).toMatchObject({ mode: 'pair', order: 'fixed' });

    await post(`/api/queues/${id}/cards`, {
      cards: [{ ref: 'p01', items: [{ kind: 'text', text: 'A', ref: 'a' }, { kind: 'text', text: 'B', ref: 'b' }] }],
    });

    for (const body of [{ mode: 'single' }, { order: 'coverage' }, { mode: 'single', order: 'coverage' }]) {
      const res = await patch(`/api/queues/${id}`, body);
      expect(res.status, JSON.stringify(body)).toBe(409);
      const { error } = (await res.json()) as { error: string };
      expect(error).toContain('1 card');
      expect(error).toContain('locked once cards exist');
    }

    // Setting them to what they already are changes nothing, so it is allowed.
    const same = await patch(`/api/queues/${id}`, { mode: 'pair', order: 'fixed', title: 'Still pair' });
    expect(same.status).toBe(200);
    expect(((await same.json()) as PatchQueueResponse).queue).toMatchObject({ mode: 'pair', title: 'Still pair' });
  });

  it('renames the link, kills the old path, and moves the public url with it', async () => {
    const created = await createQueue({ slug: 'jarvis-visualizer' });
    const id = created.queue_id;
    await post(`/api/queues/${id}/share`);
    expect((await store.getQueue(id))?.public_url).toBe('https://fake.trycloudflare.com/r/jarvis-visualizer');

    const body = (await (await patch(`/api/queues/${id}`, { slug: 'Emotion Clips' })).json()) as PatchQueueResponse;
    expect(body.link_changed).toBe(true);
    expect(body.queue.share_token).toBe('emotion-clips');
    expect(body.local_url).toBe(`${LOCAL_URL}/r/emotion-clips`);
    expect(body.share_url).toBe('https://fake.trycloudflare.com/r/emotion-clips');
    expect((await store.getQueue(id))?.public_url).toBe('https://fake.trycloudflare.com/r/emotion-clips');

    expect((await app.request('/api/r/jarvis-visualizer')).status).toBe(404);
    expect((await app.request('/api/r/emotion-clips')).status).toBe(200);
    expect((await req('/api/queues/emotion-clips/status')).status).toBe(200);

    // A rename to the name it already has is not a change…
    const same = (await (await patch('/api/queues/emotion-clips', { slug: 'emotion-clips' })).json()) as PatchQueueResponse;
    expect(same.link_changed).toBe(false);
    // …and `share` does not blame the tunnel for the rename we just did.
    const shared = (await (await post('/api/queues/emotion-clips/share')).json()) as ShareResponse;
    expect(shared).toEqual({ share_url: 'https://fake.trycloudflare.com/r/emotion-clips', changed: false });

    // `random` mints a token, like `share --slug random`.
    const random = (await (await patch('/api/queues/emotion-clips', { slug: 'random' })).json()) as PatchQueueResponse;
    expect(random.link_changed).toBe(true);
    expect(random.queue.share_token).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('409s a link name another queue holds and 404s an unknown queue', async () => {
    const created = await createQueue({ slug: 'jarvis-visualizer' });
    await createQueue({ slug: 'taken-name' });

    const clash = await patch(`/api/queues/${created.queue_id}`, { slug: 'taken-name' });
    expect(clash.status).toBe(409);
    expect(((await clash.json()) as { error: string }).error).toContain('taken-name');
    // Nothing moved.
    expect((await store.getQueue(created.queue_id))?.share_token).toBe('jarvis-visualizer');

    expect((await patch(`/api/queues/${created.queue_id}`, { slug: 'ab' })).status).toBe(400);
    expect((await patch('/api/queues/q_nope', { title: 'Nope' })).status).toBe(404);
  });

  it('shows the reviewer the edited title, intro and prompt immediately', async () => {
    const created = await createQueue({ prompt: 'Old?' });
    const token = created.queue.share_token ?? '';
    await patch(`/api/queues/${created.queue_id}`, {
      title: 'Batch 08 sprites',
      intro: 'Reject anything off-model.',
      prompt: 'Does the hair match the reference?',
    });

    const meta = (await (await app.request(`/api/r/${token}`)).json()) as ReviewerQueueMeta;
    expect(meta).toMatchObject({
      title: 'Batch 08 sprites',
      intro: 'Reject anything off-model.',
      prompt: 'Does the hair match the reference?',
    });
  });

  // --- blobs ---------------------------------------------------------------

  it('accepts a multipart upload and a raw upload, then references them by blob:<sha>', async () => {
    const png = await readFile(path.join(FIXTURES, 'sprites', 's001.png'));
    const other = await readFile(path.join(FIXTURES, 'sprites', 's002.png'));

    const form = new FormData();
    form.set('file', new File([new Uint8Array(png)], 's001.png', { type: 'image/png' }));
    const multipart = await req('/api/blobs', { method: 'POST', body: form });
    expect(multipart.status).toBe(200);
    const uploaded = (await multipart.json()) as { sha256: string; bytes: number; mime: string };
    expect(uploaded.mime).toBe('image/png');
    expect(uploaded.bytes).toBe(png.byteLength);
    expect(await blobs.has(uploaded.sha256)).toBe(true);

    const raw = await req('/api/blobs', {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: new Uint8Array(other),
    });
    const rawBody = (await raw.json()) as { sha256: string; bytes: number; mime: string };
    expect(rawBody.mime).toBe('image/png');
    expect(rawBody.sha256).not.toBe(uploaded.sha256);
    expect(await store.getBlobMeta(rawBody.sha256)).toMatchObject({ mime: 'image/png' });

    const { queue_id } = await createQueue();
    const res = await post(`/api/queues/${queue_id}/cards`, {
      cards: [{ ref: 'uploaded', kind: 'image', src: `blob:${uploaded.sha256}` }],
    });
    expect((await res.json()) as AddCardsResponse).toMatchObject({ added: 1, total: 1 });
    const cards = await store.cardsForQueue(queue_id);
    expect(cards[0]?.items[0]).toMatchObject({ kind: 'image', mime: 'image/png', blob_sha: uploaded.sha256 });
  });
});
