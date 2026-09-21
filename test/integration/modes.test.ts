/**
 * The three modes added by plan-modes, end to end over the real HTTP surface
 * (plan-modes §7 "Integration"): a real SQLite store, a real blob store, and
 * `app.request()` for every call an owner, an agent or a reviewer would make.
 *
 * What is pinned here is the contract a consumer codes against — that a
 * reviewer's card arrives with its answer list resolved and its items sided,
 * that an illegal verdict is a 400 naming the thing that was wrong, and that
 * the option list stops being editable in exactly the ways §2.1 says.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  AddCardsResponse,
  CardInput,
  CreateQueueResponse,
  JoinResponse,
  NextResponse,
  Option,
  ResultsDocument,
  ReviewerQueueMeta,
  Verdict,
} from '../../src/core/model.js';
import { DiskBlobStore } from '../../src/infra/disk-blobs.js';
import { SqliteStore } from '../../src/infra/sqlite-store.js';
import { createApp } from '../../src/server/app.js';

const TOKEN = 'owner-token-for-tests';
const LOCAL_URL = 'http://127.0.0.1:4747';

const EMOTIONS: Option[] = [
  { id: 'happy', label: 'Happy', hint: 'playful, teasing' },
  { id: 'smug', label: 'Smug' },
  { id: 'angry', label: 'Angry' },
];

const BEATS: Option[] = [
  { id: 'joke', label: 'A joke' },
  { id: 'taunt', label: 'A taunt' },
];

describe('modes over the API', () => {
  let dir: string;
  let store: SqliteStore;
  let app: Hono;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'tt-modes-'));
    store = new SqliteStore(':memory:');
    app = createApp({
      store,
      blobs: new DiskBlobStore(path.join(dir, 'blobs')),
      tunnel: null,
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

  const patch = (pathname: string, body: unknown): Promise<Response> =>
    req(pathname, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  const create = async (config: Record<string, unknown>): Promise<CreateQueueResponse> => {
    const res = await post('/api/queues', { title: 'A queue', ...config });
    expect(res.status).toBe(201);
    return (await res.json()) as CreateQueueResponse;
  };

  const addCards = async (id: string, cards: CardInput[]): Promise<AddCardsResponse> => {
    const res = await post(`/api/queues/${id}/cards`, { cards });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as AddCardsResponse;
  };

  const join = async (token: string, name: string): Promise<string> => {
    const res = await app.request(`/api/r/${token}/join`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, email: `${name}@example.com` }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as JoinResponse).reviewer.id).toBeTruthy();
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };

  const next = async (token: string, cookie: string): Promise<NextResponse> => {
    const res = await app.request(`/api/r/${token}/next`, { headers: { cookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as NextResponse;
  };

  const judgeRaw = async (token: string, cookie: string, cardId: string, verdict: Verdict): Promise<Response> =>
    app.request(`/api/r/${token}/judge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ card_id: cardId, verdict }),
    });

  /** The server answers `{error}`; reading it as JSON keeps the quotes in the message readable. */
  const errorOf = async (res: Response): Promise<string> => {
    const body = (await res.json()) as { error?: string };
    return body.error ?? '';
  };

  const resultsDoc = async (id: string): Promise<ResultsDocument> => {
    const res = await req(`/api/queues/${id}/results`);
    expect(res.status).toBe(200);
    return (await res.json()) as ResultsDocument;
  };

  // --- choose ---------------------------------------------------------------

  describe('choose', () => {
    const setup = async () => {
      const created = await create({ mode: 'choose', options: EMOTIONS, order: 'fixed', prompt: 'What is he feeling?' });
      await addCards(created.queue_id, [
        { ref: 'l01', text: '"Second to the right, and straight on till morning."' },
        { ref: 'l02', text: '"I forget them after I kill them."', options: [...EMOTIONS, { id: 'cold', label: 'Cold' }] },
      ]);
      const token = created.queue.share_token ?? '';
      return { created, token, cookie: await join(token, 'ana') };
    };

    it('serves the queue list on the meta and the resolved list on the card', async () => {
      const { token, cookie } = await setup();
      const meta = (await (await app.request(`/api/r/${token}`, { headers: { cookie } })).json()) as ReviewerQueueMeta;
      expect(meta.mode).toBe('choose');
      expect(meta.options).toEqual(EMOTIONS);

      const first = await next(token, cookie);
      if (first.done) throw new Error('expected a card');
      // l01 has no list of its own, so the queue's is resolved onto it.
      expect(first.card.options).toEqual(EMOTIONS);
    });

    it("prefers the card's own list", async () => {
      const { created, token, cookie } = await setup();
      const first = await next(token, cookie);
      if (first.done) throw new Error('expected a card');
      expect((await judgeRaw(token, cookie, first.card.id, 'happy')).status).toBe(200);

      const second = await next(token, cookie);
      if (second.done) throw new Error('expected a second card');
      expect(second.card.options?.map((o) => o.id)).toEqual(['happy', 'smug', 'angry', 'cold']);
      expect((await judgeRaw(token, cookie, second.card.id, 'cold')).status).toBe(200);

      const doc = await resultsDoc(created.queue_id);
      expect(doc.cards.map((c) => c.summary.consensus)).toEqual(['happy', 'cold']);
      expect(doc.summary.counts).toEqual({ happy: 1, cold: 1 });
    });

    it('a stray id is a 400 that names it; skip is always fine', async () => {
      const { token, cookie } = await setup();
      const first = await next(token, cookie);
      if (first.done) throw new Error('expected a card');

      const bad = await judgeRaw(token, cookie, first.card.id, 'sad');
      expect(bad.status).toBe(400);
      expect(await errorOf(bad)).toContain('"sad" is not one of this card\'s options');

      // `cold` belongs to the other card: the list in force is per card.
      expect((await judgeRaw(token, cookie, first.card.id, 'cold')).status).toBe(400);
      expect((await judgeRaw(token, cookie, first.card.id, 'skip')).status).toBe(200);
    });

    it('refuses to create a choose queue whose cards have nothing to choose from', async () => {
      const created = await create({ mode: 'choose' });
      const res = await post(`/api/queues/${created.queue_id}/cards`, { cards: [{ ref: 'l01', text: 'a line' }] });
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toContain('this choose queue has no options');
    });
  });

  // --- select ---------------------------------------------------------------

  describe('select', () => {
    const setup = async () => {
      const created = await create({ mode: 'select', options: BEATS, order: 'fixed' });
      await addCards(created.queue_id, [{ ref: 'b01', text: '"Old, alone, done for."' }]);
      const token = created.queue.share_token ?? '';
      return { created, token, cookie: await join(token, 'ana') };
    };

    it('takes a set, and takes the empty set as "none of these"', async () => {
      const { created, token, cookie } = await setup();
      const first = await next(token, cookie);
      if (first.done) throw new Error('expected a card');
      expect((await judgeRaw(token, cookie, first.card.id, ['joke', 'taunt'])).status).toBe(200);

      const doc = await resultsDoc(created.queue_id);
      expect(doc.cards[0]?.judgments[0]?.verdict).toEqual(['joke', 'taunt']);
      expect(doc.cards[0]?.summary.counts).toEqual({ joke: 1, taunt: 1 });

      const other = await create({ mode: 'select', options: BEATS, order: 'fixed', title: 'Another' });
      await addCards(other.queue_id, [{ ref: 'b02', text: 'a line' }]);
      const token2 = other.queue.share_token ?? '';
      const cookie2 = await join(token2, 'bo');
      const card2 = await next(token2, cookie2);
      if (card2.done) throw new Error('expected a card');
      expect((await judgeRaw(token2, cookie2, card2.card.id, [])).status).toBe(200);
      expect((await resultsDoc(other.queue_id)).cards[0]?.judgments[0]?.verdict).toEqual([]);
    });

    it('rejects an unknown id and a repeated one, naming each', async () => {
      const { token, cookie } = await setup();
      const first = await next(token, cookie);
      if (first.done) throw new Error('expected a card');

      const stray = await judgeRaw(token, cookie, first.card.id, ['joke', 'lie']);
      expect(stray.status).toBe(400);
      expect(await errorOf(stray)).toContain('"lie" is not one of this card\'s options');

      const twice = await judgeRaw(token, cookie, first.card.id, ['joke', 'joke']);
      expect(twice.status).toBe(400);
      expect(await errorOf(twice)).toContain('"joke" appears twice');

      // `skip` as an id would shadow the abstention, so it is never one.
      const asId = await judgeRaw(token, cookie, first.card.id, ['skip']);
      expect(asId.status).toBe(400);
    });
  });

  // --- match ----------------------------------------------------------------

  describe('match', () => {
    const SCENE: CardInput = {
      ref: 'm01',
      items: [
        { text: '"Second to the right…"', side: 'left' },
        { text: '"Boy, why are you crying?"', side: 'left' },
        { text: 'Peter', side: 'right' },
        { text: 'Wendy', side: 'right' },
      ],
    };

    const setup = async () => {
      const created = await create({ mode: 'match', order: 'fixed' });
      await addCards(created.queue_id, [SCENE]);
      const token = created.queue.share_token ?? '';
      return { created, token, cookie: await join(token, 'ana') };
    };

    it('serves items with their side and their generated refs', async () => {
      const { token, cookie } = await setup();
      const first = await next(token, cookie);
      if (first.done) throw new Error('expected a card');
      expect(first.card.options).toBeNull();
      expect(first.card.items.map((i) => [i.ref, i.side])).toEqual([
        ['left-1', 'left'],
        ['left-2', 'left'],
        ['right-1', 'right'],
        ['right-2', 'right'],
      ]);
    });

    it('takes pairs, and reports the ones a majority agreed on', async () => {
      const { created, token, cookie } = await setup();
      const first = await next(token, cookie);
      if (first.done) throw new Error('expected a card');
      const res = await judgeRaw(token, cookie, first.card.id, [
        ['left-1', 'right-1'],
        ['left-2', 'right-2'],
      ]);
      expect(res.status).toBe(200);

      const doc = await resultsDoc(created.queue_id);
      expect(doc.cards[0]?.summary.consensus).toEqual([
        ['left-1', 'right-1'],
        ['left-2', 'right-2'],
      ]);
      expect(doc.cards[0]?.items.map((i) => i.side)).toEqual(['left', 'left', 'right', 'right']);
    });

    it('400s a right ref on the left, a left ref twice, and a ref from another card', async () => {
      const { token, cookie } = await setup();
      const first = await next(token, cookie);
      if (first.done) throw new Error('expected a card');
      const id = first.card.id;

      const sided = await judgeRaw(token, cookie, id, [['right-1', 'right-2']]);
      expect(sided.status).toBe(400);
      expect(await errorOf(sided)).toContain('"right-1" is on the right of this card');

      const twice = await judgeRaw(token, cookie, id, [
        ['left-1', 'right-1'],
        ['left-1', 'right-2'],
      ]);
      expect(twice.status).toBe(400);
      expect(await errorOf(twice)).toContain('"left-1" is placed twice');

      const alien = await judgeRaw(token, cookie, id, [['left-9', 'right-1']]);
      expect(alien.status).toBe(400);
      expect(await errorOf(alien)).toContain('"left-9" is not an item on this card');
    });

    it('rejects a match card that is missing a side, at add time', async () => {
      const created = await create({ mode: 'match' });
      const res = await post(`/api/queues/${created.queue_id}/cards`, {
        cards: [{ ref: 'bad', items: [{ text: 'a', side: 'left' }, { text: 'b' }] }],
      });
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toContain('match cards need side');
    });
  });

  // --- the option rules (§2.1) ---------------------------------------------

  describe('PATCH option rules', () => {
    it('rejects options in a mode that has none', async () => {
      const created = await create({ mode: 'single' });
      const res = await post('/api/queues', { title: 'Nope', mode: 'single', options: EMOTIONS });
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toContain('options apply to choose and select mode only');

      const patched = await patch(`/api/queues/${created.queue_id}`, { options: EMOTIONS });
      expect(patched.status).toBe(400);
    });

    it('switches an empty queue to choose and gives it a list in one call', async () => {
      const created = await create({ mode: 'single' });
      const res = await patch(`/api/queues/${created.queue_id}`, { mode: 'choose', options: EMOTIONS });
      expect(res.status, await res.clone().text()).toBe(200);
      expect((await store.getQueue(created.queue_id))?.options).toEqual(EMOTIONS);
    });

    it('relabels and appends once cards exist, but never removes or renames an id', async () => {
      const created = await create({ mode: 'choose', options: EMOTIONS });
      await addCards(created.queue_id, [{ ref: 'l01', text: 'a line' }]);

      const relabel = await patch(`/api/queues/${created.queue_id}`, {
        options: [
          { id: 'happy', label: 'Delighted', hint: 'playful' },
          { id: 'smug', label: 'Smug' },
          { id: 'angry', label: 'Angry' },
          { id: 'sad', label: 'Sad' },
        ],
      });
      expect(relabel.status, await relabel.clone().text()).toBe(200);
      expect((await store.getQueue(created.queue_id))?.options?.map((o) => o.label)).toEqual([
        'Delighted',
        'Smug',
        'Angry',
        'Sad',
      ]);

      const removed = await patch(`/api/queues/${created.queue_id}`, {
        options: [
          { id: 'happy', label: 'Delighted' },
          { id: 'smug', label: 'Smug' },
        ],
      });
      expect(removed.status).toBe(409);
      const message = await errorOf(removed);
      expect(message).toContain('angry');
      expect(message).toContain('sad');

      // Renaming is a removal plus an addition, and is refused the same way.
      const renamed = await patch(`/api/queues/${created.queue_id}`, {
        options: [
          { id: 'delighted', label: 'Delighted' },
          { id: 'smug', label: 'Smug' },
          { id: 'angry', label: 'Angry' },
          { id: 'sad', label: 'Sad' },
        ],
      });
      expect(renamed.status).toBe(409);
      expect(await errorOf(renamed)).toContain('happy');
    });

    it('refuses a duplicate id and a reserved one at the door', async () => {
      const dupe = await post('/api/queues', {
        title: 'Dupe',
        mode: 'choose',
        options: [...EMOTIONS, { id: 'happy', label: 'Happy again' }],
      });
      expect(dupe.status).toBe(400);
      expect(await errorOf(dupe)).toContain('duplicate option id "happy"');

      const reserved = await post('/api/queues', {
        title: 'Reserved',
        mode: 'choose',
        options: [{ id: 'skip', label: 'Skip' }, { id: 'happy', label: 'Happy' }],
      });
      expect(reserved.status).toBe(400);
    });
  });
});
