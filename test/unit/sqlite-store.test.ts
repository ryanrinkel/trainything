import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../../src/core/ids.js';
import { DuplicateJudgmentError, NotFoundError } from '../../src/core/model.js';
import type { NewCard, NewJudgment, NewQueue, NewReviewer, Verdict } from '../../src/core/model.js';
import { MIGRATIONS } from '../../src/infra/migrations.js';
import { SqliteStore } from '../../src/infra/sqlite-store.js';

const T0 = '2026-09-09T12:00:00.000Z';

function newQueue(over: Partial<NewQueue> = {}): NewQueue {
  return {
    id: newId('q'),
    owner_id: 'local',
    project: 'sprites',
    title: 'Batch 07',
    intro: null,
    outro: null,
    mode: 'single',
    feedback: 'optional',
    identity: 'name_email',
    order: 'coverage',
    completion: {},
    options: null,
    prompt: null,
    target: null,
    share_token: null,
    created_at: T0,
    ...over,
  };
}

function newCard(ref: string, over: Partial<NewCard> = {}): NewCard {
  const id = newId('c');
  return {
    id,
    ref,
    prompt: null,
    label: null,
    options: null,
    meta: { batch: 7 },
    items: [
      {
        id: newId('i'),
        kind: 'image',
        ref,
        side: null,
        meta: { src_kind: 'path' },
        blob_sha: 'a'.repeat(64),
        text: null,
        mime: 'image/png',
        width: 64,
        height: 64,
        duration_ms: null,
      },
    ],
    ...over,
  };
}

function newReviewer(queueId: string, hash: string, over: Partial<NewReviewer> = {}): NewReviewer {
  return {
    id: newId('rv'),
    queue_id: queueId,
    name: `reviewer ${hash}`,
    email: `${hash}@example.com`,
    email_hash: hash,
    created_at: T0,
    ...over,
  };
}

function judgment(cardId: string, reviewerId: string, verdict: Verdict = 'accept', at = T0): NewJudgment {
  return { id: newId('j'), card_id: cardId, reviewer_id: reviewerId, verdict, note: null, ms: 900, created_at: at };
}

describe('SqliteStore', () => {
  let store: SqliteStore;

  beforeEach(() => {
    store = new SqliteStore(':memory:');
  });

  // --- queues --------------------------------------------------------------

  it('creates, gets and lists queues, filtering by project', async () => {
    const a = await store.createQueue(newQueue({ project: 'sprites', title: 'A' }));
    const b = await store.createQueue(newQueue({ project: 'rp', title: 'B', completion: { min_reviews_per_card: 2 } }));

    expect(a.status).toBe('open');
    expect(a.closed_at).toBeNull();
    expect(a.order).toBe('coverage');
    expect(a.completion).toEqual({});

    const fetched = await store.getQueue(b.id);
    expect(fetched?.completion).toEqual({ min_reviews_per_card: 2 });
    expect(await store.getQueue('q_missing')).toBeUndefined();

    const all = await store.listQueues();
    expect(all.map((q) => q.id).sort()).toEqual([a.id, b.id].sort());
    const sprites = await store.listQueues({ project: 'sprites' });
    expect(sprites.map((q) => q.id)).toEqual([a.id]);
  });

  it('closes idempotently and keeps the first closed_at', async () => {
    const q = await store.createQueue(newQueue());
    const first = await store.closeQueue(q.id, '2026-09-09T13:00:00.000Z');
    expect(first.status).toBe('closed');
    expect(first.closed_at).toBe('2026-09-09T13:00:00.000Z');

    const second = await store.closeQueue(q.id, '2026-09-09T14:00:00.000Z');
    expect(second.closed_at).toBe('2026-09-09T13:00:00.000Z');

    await expect(store.closeQueue('q_missing', T0)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('round-trips the queue prompt and target, defaulting both to null', async () => {
    const plain = await store.createQueue(newQueue());
    expect(plain.prompt).toBeNull();
    expect(plain.target).toBeNull();

    const q = await store.createQueue(
      newQueue({ prompt: 'Does the hair match the reference?', target: 20, share_token: 'tok_pt' }),
    );
    expect(q.prompt).toBe('Does the hair match the reference?');
    expect(q.target).toBe(20);

    // Every read path goes through toQueue, so check all three.
    const fetched = await store.getQueue(q.id);
    expect(fetched?.prompt).toBe('Does the hair match the reference?');
    expect(fetched?.target).toBe(20);
    expect(typeof fetched?.target).toBe('number');
    const byToken = await store.getQueueByShareToken('tok_pt');
    expect(byToken?.target).toBe(20);
    const listed = (await store.listQueues()).find((row) => row.id === q.id);
    expect(listed?.prompt).toBe('Does the hair match the reference?');
  });

  it('sets and looks up a share token', async () => {
    const q = await store.createQueue(newQueue());
    expect(await store.getQueueByShareToken('nope')).toBeUndefined();
    await store.setShareToken(q.id, 'tok123');
    expect((await store.getQueueByShareToken('tok123'))?.id).toBe(q.id);
    expect((await store.getQueue(q.id))?.share_token).toBe('tok123');
    await expect(store.setShareToken('q_missing', 'x')).rejects.toBeInstanceOf(NotFoundError);
  });

  // --- cards & items -------------------------------------------------------

  it('appends cards with continuing positions across batches', async () => {
    const q = await store.createQueue(newQueue());
    await store.addCards(q.id, [newCard('s001.png'), newCard('s002.png'), newCard('s003.png')]);
    await store.addCards(q.id, [newCard('s004.png'), newCard('s005.png')]);

    const cards = await store.cardsForQueue(q.id);
    expect(cards.map((c) => c.position)).toEqual([0, 1, 2, 3, 4]);
    expect(cards.map((c) => c.ref)).toEqual(['s001.png', 's002.png', 's003.png', 's004.png', 's005.png']);
    expect(cards[0]?.meta).toEqual({ batch: 7 });
    expect(cards[0]?.items).toHaveLength(1);
    expect(cards[0]?.items[0]?.position).toBe(0);
    expect(cards[0]?.items[0]?.mime).toBe('image/png');
    expect(cards[0]?.items[0]?.meta).toEqual({ src_kind: 'path' });
    // Plain objects, not null-prototype rows.
    expect(Object.getPrototypeOf(cards[0]?.meta ?? {})).toBe(Object.prototype);

    await expect(store.addCards('q_missing', [newCard('x.png')])).rejects.toBeInstanceOf(NotFoundError);
  });

  it('numbers multiple items on a card from 0 in the given order', async () => {
    const q = await store.createQueue(newQueue({ mode: 'pair' }));
    const card = newCard('pair-1');
    card.items = [
      { ...card.items[0]!, id: newId('i'), ref: 'a.png' },
      { ...card.items[0]!, id: newId('i'), ref: 'b.png' },
    ];
    await store.addCards(q.id, [card]);
    const [stored] = await store.cardsForQueue(q.id);
    expect(stored?.items.map((i) => [i.position, i.ref])).toEqual([
      [0, 'a.png'],
      [1, 'b.png'],
    ]);
  });

  it('round-trips a card label, defaulting to null', async () => {
    const q = await store.createQueue(newQueue({ share_token: 'tok_label' }));
    await store.addCards(q.id, [newCard('happy.mp4', { label: 'happy' }), newCard('idle.mp4')]);
    const cards = await store.cardsForQueue(q.id);
    expect(cards.map((c) => [c.ref, c.label])).toEqual([
      ['happy.mp4', 'happy'],
      ['idle.mp4', null],
    ]);
  });

  it('gets one card and scopes items to their queue', async () => {
    const q1 = await store.createQueue(newQueue());
    const q2 = await store.createQueue(newQueue({ project: 'other' }));
    const c1 = newCard('own.png');
    const c2 = newCard('foreign.png');
    await store.addCards(q1.id, [c1]);
    await store.addCards(q2.id, [c2]);

    expect((await store.getCard(c1.id))?.ref).toBe('own.png');
    expect(await store.getCard('c_missing')).toBeUndefined();

    const ownItem = c1.items[0]!.id;
    const foreignItem = c2.items[0]!.id;
    expect((await store.itemInQueue(q1.id, ownItem))?.id).toBe(ownItem);
    expect(await store.itemInQueue(q1.id, foreignItem)).toBeUndefined();
  });

  // --- blobs ---------------------------------------------------------------

  it('stores and reads blob metadata idempotently', async () => {
    const sha = 'b'.repeat(64);
    expect(await store.getBlobMeta(sha)).toBeUndefined();
    await store.putBlobMeta({ sha256: sha, mime: 'image/png', bytes: 1234, created_at: T0 });
    await store.putBlobMeta({ sha256: sha, mime: 'image/png', bytes: 1234, created_at: T0 });
    expect(await store.getBlobMeta(sha)).toEqual({ sha256: sha, mime: 'image/png', bytes: 1234, created_at: T0 });
  });

  // --- reviewers -----------------------------------------------------------

  it('upserts a reviewer to the same row and bumps last_seen_at', async () => {
    const q = await store.createQueue(newQueue());
    const first = await store.upsertReviewer(newReviewer(q.id, 'hash-1'));
    expect(first.last_seen_at).toBe(T0);

    const later = '2026-09-09T15:30:00.000Z';
    const second = await store.upsertReviewer(newReviewer(q.id, 'hash-1', { created_at: later }));
    expect(second.id).toBe(first.id);
    expect(second.created_at).toBe(T0);
    expect(second.last_seen_at).toBe(later);

    const other = await store.upsertReviewer(newReviewer(q.id, 'hash-2'));
    expect(other.id).not.toBe(first.id);

    expect((await store.getReviewer(first.id))?.email_hash).toBe('hash-1');
    expect(await store.getReviewer('rv_missing')).toBeUndefined();
    expect((await store.reviewersForQueue(q.id)).map((r) => r.id).sort()).toEqual([first.id, other.id].sort());

    await store.touchReviewer(first.id, '2026-09-10T00:00:00.000Z');
    expect((await store.getReviewer(first.id))?.last_seen_at).toBe('2026-09-10T00:00:00.000Z');
  });

  // --- serving & judgments -------------------------------------------------

  /** q with 3 cards, 3 reviewers, judgment counts per card: c0=2, c1=1, c2=0. */
  async function seeded() {
    const q = await store.createQueue(newQueue());
    const cards = [newCard('c0.png'), newCard('c1.png'), newCard('c2.png')];
    await store.addCards(q.id, cards);
    const rvA = await store.upsertReviewer(newReviewer(q.id, 'a'));
    const rvB = await store.upsertReviewer(newReviewer(q.id, 'b'));
    const rvC = await store.upsertReviewer(newReviewer(q.id, 'c'));
    await store.insertJudgment(judgment(cards[0]!.id, rvA.id));
    await store.insertJudgment(judgment(cards[0]!.id, rvB.id, 'reject'));
    await store.insertJudgment(judgment(cards[1]!.id, rvA.id, 'skip'));
    return { q, cards, rvA, rvB, rvC };
  }

  it('coverage order serves the least-judged unseen card', async () => {
    const { q, cards, rvC } = await seeded();
    const next = await store.nextCardFor(q.id, rvC.id, 'coverage');
    expect(next?.id).toBe(cards[2]!.id);
    expect(next?.items).toHaveLength(1);
  });

  it('fixed order serves by position', async () => {
    const { q, cards, rvC } = await seeded();
    const next = await store.nextCardFor(q.id, rvC.id, 'fixed');
    expect(next?.id).toBe(cards[0]!.id);
  });

  it('skips cards the reviewer already judged and stops when none are left', async () => {
    const { q, cards, rvA } = await seeded();
    const next = await store.nextCardFor(q.id, rvA.id, 'fixed');
    expect(next?.id).toBe(cards[2]!.id);
    await store.insertJudgment(judgment(cards[2]!.id, rvA.id));
    expect(await store.nextCardFor(q.id, rvA.id, 'fixed')).toBeUndefined();
    expect(await store.nextCardFor(q.id, rvA.id, 'coverage')).toBeUndefined();
  });

  it('rejects a second judgment for the same (card, reviewer)', async () => {
    const { cards, rvA } = await seeded();
    await expect(store.insertJudgment(judgment(cards[0]!.id, rvA.id, 'reject'))).rejects.toBeInstanceOf(
      DuplicateJudgmentError,
    );
  });

  it('returns the inserted judgment and lists them per queue', async () => {
    const { q, cards, rvC } = await seeded();
    const j = await store.insertJudgment({
      id: newId('j'),
      card_id: cards[2]!.id,
      reviewer_id: rvC.id,
      verdict: 'reject',
      note: 'hands are wrong',
      ms: 1200,
      created_at: '2026-09-09T12:05:00.000Z',
    });
    expect(j.verdict).toBe('reject');
    expect(j.note).toBe('hands are wrong');
    expect(j.ms).toBe(1200);

    const all = await store.judgmentsForQueue(q.id);
    expect(all).toHaveLength(4);
    expect(all.at(-1)?.id).toBe(j.id);

    expect(await store.judgedCountForReviewer(q.id, rvC.id)).toBe(1);
    const { rvA } = { rvA: (await store.reviewersForQueue(q.id)).find((r) => r.email_hash === 'a')! };
    expect(await store.judgedCountForReviewer(q.id, rvA.id)).toBe(2);
  });

  it("deletes a judgment only when it is the reviewer's newest in the queue", async () => {
    const { cards, rvA, rvC } = await seeded();
    // Same timestamp on purpose: insertion order breaks the tie.
    await store.insertJudgment(judgment(cards[1]!.id, rvC.id));
    await store.insertJudgment(judgment(cards[2]!.id, rvC.id, 'reject'));

    // Not the newest: refused, and nothing changes.
    expect(await store.deleteLatestJudgment(cards[1]!.id, rvC.id)).toBe(false);
    // The newest goes, however old it is (no clock).
    expect(await store.deleteLatestJudgment(cards[2]!.id, rvC.id)).toBe(true);
    expect(await store.deleteLatestJudgment(cards[2]!.id, rvC.id)).toBe(false);
    // Now the one before it is the newest.
    expect(await store.deleteLatestJudgment(cards[1]!.id, rvC.id)).toBe(true);
    expect(await store.judgedCountForReviewer((await store.getCard(cards[0]!.id))!.queue_id, rvC.id)).toBe(0);
    // Another reviewer's judgments are untouched.
    expect(await store.deleteLatestJudgment(cards[1]!.id, rvA.id)).toBe(true);
    expect(await store.deleteLatestJudgment(cards[0]!.id, rvA.id)).toBe(true);
  });

  it('counts a queue, ignoring reviewers who have not judged', async () => {
    const { q } = await seeded();
    expect(await store.countsForQueue(q.id)).toEqual({
      cards: 3,
      judged: 2,
      judgments: 3,
      reviewers: 2, // rvC joined but judged nothing
      min_per_card: 0,
      mean_per_card: 1,
    });
  });

  it('counts an empty queue without dividing by zero', async () => {
    const q = await store.createQueue(newQueue());
    expect(await store.countsForQueue(q.id)).toEqual({
      cards: 0,
      judged: 0,
      judgments: 0,
      reviewers: 0,
      min_per_card: 0,
      mean_per_card: 0,
    });
  });

  it('rounds mean_per_card to two decimals', async () => {
    const q = await store.createQueue(newQueue());
    const cards = [newCard('a'), newCard('b'), newCard('c')];
    await store.addCards(q.id, cards);
    const rv = await store.upsertReviewer(newReviewer(q.id, 'a'));
    const rv2 = await store.upsertReviewer(newReviewer(q.id, 'b'));
    await store.insertJudgment(judgment(cards[0]!.id, rv.id));
    await store.insertJudgment(judgment(cards[0]!.id, rv2.id));
    await store.insertJudgment(judgment(cards[1]!.id, rv.id));
    await store.insertJudgment(judgment(cards[2]!.id, rv.id));
    const counts = await store.countsForQueue(q.id);
    expect(counts.mean_per_card).toBe(1.33);
    expect(counts.min_per_card).toBe(1);
  });

  it('closes cleanly', async () => {
    await expect(store.close()).resolves.toBeUndefined();
  });

  // --- the mode columns (plan-modes §2.2, §2.3) ----------------------------

  it('round-trips the queue and card answer lists, and an item side', async () => {
    const options = [
      { id: 'happy', label: 'Happy', hint: 'playful' },
      { id: 'angry', label: 'Angry' },
    ];
    const q = await store.createQueue(newQueue({ mode: 'choose', options }));
    expect((await store.getQueue(q.id))?.options).toEqual(options);

    const own = [
      { id: 'worried', label: 'Worried' },
      { id: 'tender', label: 'Tender' },
    ];
    await store.addCards(q.id, [
      { ...newCard('l01'), options: own },
      { ...newCard('l02'), options: null },
      {
        ...newCard('m01'),
        items: [
          { ...newCard('x').items[0]!, id: newId('i'), ref: 'left-1', side: 'left', kind: 'text', text: 'a line', blob_sha: null },
          { ...newCard('x').items[0]!, id: newId('i'), ref: 'right-1', side: 'right', kind: 'text', text: 'Peter', blob_sha: null },
        ],
      },
    ]);

    const cards = await store.cardsForQueue(q.id);
    expect(cards.map((c) => c.options)).toEqual([own, null, null]);
    expect(cards[2]?.items.map((i) => [i.ref, i.side])).toEqual([
      ['left-1', 'left'],
      ['right-1', 'right'],
    ]);
  });

  it('stores a string verdict raw and an array verdict as JSON, and reads both back', async () => {
    const q = await store.createQueue(newQueue({ mode: 'select' }));
    await store.addCards(q.id, [newCard('c1'), newCard('c2'), newCard('c3'), newCard('c4')]);
    const cards = await store.cardsForQueue(q.id);
    const rv = await store.upsertReviewer({
      id: newId('rv'),
      queue_id: q.id,
      name: 'Ana',
      email: 'ana@example.com',
      email_hash: 'h_ana',
      created_at: T0,
    });

    const verdicts: Verdict[] = ['happy', ['joke', 'taunt'], [], [['left-1', 'right-2']]];
    await Promise.all(
      cards.map((card, i) =>
        store.insertJudgment({
          id: newId('j'),
          card_id: card.id,
          reviewer_id: rv.id,
          verdict: verdicts[i]!,
          note: null,
          ms: 100,
          created_at: T0,
        }),
      ),
    );

    const back = await store.judgmentsForQueue(q.id);
    const byCard = new Map(back.map((j) => [j.card_id, j.verdict]));
    expect(cards.map((c) => byCard.get(c.id))).toEqual(verdicts);

    // A string verdict is stored as itself, which is what keeps every row
    // written before the new modes readable — and `WHERE verdict = 'happy'`
    // working.
    const raw = store.db.prepare('SELECT verdict FROM judgments ORDER BY id').all() as Array<{ verdict: string }>;
    expect(raw.map((r) => r.verdict).sort()).toEqual(
      ['happy', '["joke","taunt"]', '[]', '[["left-1","right-2"]]'].sort(),
    );
  });

  it('reads a verdict written before the new modes back unchanged', async () => {
    const q = await store.createQueue(newQueue());
    await store.addCards(q.id, [newCard('c1')]);
    const card = (await store.cardsForQueue(q.id))[0]!;
    const rv = await store.upsertReviewer({
      id: newId('rv'),
      queue_id: q.id,
      name: null,
      email: null,
      email_hash: 'h_anon',
      created_at: T0,
    });
    // Exactly the row the old code wrote: TEXT, no JSON anywhere.
    store.db
      .prepare(`INSERT INTO judgments (id, card_id, reviewer_id, verdict, note, ms, created_at) VALUES (?, ?, ?, 'accept', NULL, 800, ?)`)
      .run('j_old', card.id, rv.id, T0);
    expect((await store.judgmentsForQueue(q.id))[0]?.verdict).toBe('accept');
  });

});

describe('SqliteStore migrations', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'tt-migrate-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('005 names never-shared queues after their titles and leaves shared ones alone', async () => {
    const file = path.join(dir, 'v4.db');
    const old = new DatabaseSync(file);
    for (const [i, m] of MIGRATIONS.slice(0, 4).entries()) {
      if (typeof m !== 'string') throw new Error('the first four migrations are SQL');
      old.exec(m);
      old.exec(`PRAGMA user_version = ${i + 1}`);
    }
    const insert = old.prepare(
      `INSERT INTO queues
         (id, owner_id, project, title, intro, mode, feedback, identity, order_mode,
          completion_json, status, share_token, public_url, created_at, closed_at)
       VALUES (?, 'local', 'p', ?, NULL, 'single', 'optional', 'name_email', 'coverage',
               '{}', 'open', ?, ?, ?, NULL)`,
    );
    insert.run('q_a', 'Jarvis Visualizer', 'An31enfhl-tJU-9I5GHYug', null, '2026-09-15T00:00:00.000Z');
    insert.run('q_b', 'Jarvis Visualizer', 'P8DBFhDIlbq-msiCvnuvhg', null, '2026-09-16T00:00:00.000Z');
    insert.run('q_c', 'Holmes: attribution pass', 'tmaFhll11_Sp1uHnahnohw', 'https://x.trycloudflare.com/r/tmaFhll11_Sp1uHnahnohw', '2026-09-10T00:00:00.000Z');
    insert.run('q_d', 'Already named', 'already-named', null, '2026-09-18T00:00:00.000Z');
    old.close();

    const store = new SqliteStore(file);
    try {
      const tokens = Object.fromEntries(
        await Promise.all(['q_a', 'q_b', 'q_c', 'q_d'].map(async (id) => [id, (await store.getQueue(id))?.share_token])),
      );
      expect(tokens).toEqual({
        q_a: 'jarvis-visualizer',
        q_b: 'jarvis-visualizer-2',
        q_c: 'tmaFhll11_Sp1uHnahnohw',
        q_d: 'already-named',
      });
    } finally {
      store.close();
    }
  });

  it('006 adds the mode columns and leaves every single/pair row exactly as it was', async () => {
    const file = path.join(dir, 'v5.db');
    const old = new DatabaseSync(file);
    // Everything up to and including 005 — 005 is a function, so it runs against
    // the rows the first four migrations' schema allows.
    for (const [i, m] of MIGRATIONS.slice(0, 5).entries()) {
      if (typeof m === 'string') old.exec(m);
      else m(old);
      old.exec(`PRAGMA user_version = ${i + 1}`);
    }
    old
      .prepare(
        `INSERT INTO queues
           (id, owner_id, project, title, intro, mode, feedback, identity, order_mode,
            completion_json, status, share_token, public_url, prompt, target, created_at, closed_at)
         VALUES ('q_old', 'local', 'p', 'Batch 07', NULL, 'single', 'on_reject', 'name_email', 'coverage',
                 '{}', 'open', 'batch-07', NULL, 'Hair correct?', 20, '2026-09-18T00:00:00.000Z', NULL)`,
      )
      .run();
    old
      .prepare(
        `INSERT INTO cards (id, queue_id, position, ref, prompt, label, meta_json)
         VALUES ('c_old', 'q_old', 0, 's001', NULL, 'variant 3', '{"batch":7}')`,
      )
      .run();
    old
      .prepare(
        `INSERT INTO items (id, card_id, position, kind, ref, meta_json, blob_sha, text, mime, width, height, duration_ms)
         VALUES ('i_old', 'c_old', 0, 'text', 's001', '{}', NULL, 'a line', 'text/plain', NULL, NULL, NULL)`,
      )
      .run();
    old
      .prepare(
        `INSERT INTO reviewers (id, queue_id, name, email, email_hash, token_hash, created_at, last_seen_at)
         VALUES ('rv_old', 'q_old', 'Ana', 'ana@example.com', 'h', NULL, '2026-09-18T00:00:00.000Z', '2026-09-18T00:00:00.000Z')`,
      )
      .run();
    old
      .prepare(
        `INSERT INTO judgments (id, card_id, reviewer_id, verdict, note, ms, created_at)
         VALUES ('j_old', 'c_old', 'rv_old', 'accept', 'looks right', 900, '2026-09-18T00:01:00.000Z')`,
      )
      .run();
    old.close();

    const store = new SqliteStore(file);
    try {
      const version = store.db.prepare('PRAGMA user_version').get() as { user_version: number | bigint };
      expect(Number(version.user_version)).toBe(MIGRATIONS.length);

      // Nothing moved: the new columns simply read back null.
      const queue = await store.getQueue('q_old');
      expect(queue).toMatchObject({ mode: 'single', prompt: 'Hair correct?', target: 20, options: null });
      const card = await store.getCard('c_old');
      expect(card).toMatchObject({ ref: 's001', label: 'variant 3', options: null, meta: { batch: 7 } });
      expect(card?.items[0]).toMatchObject({ ref: 's001', side: null, text: 'a line' });
      const judgments = await store.judgmentsForQueue('q_old');
      expect(judgments).toHaveLength(1);
      expect(judgments[0]?.verdict).toBe('accept');

      // And the migrated database now takes a queue that uses them.
      const fresh = await store.createQueue(
        newQueue({ id: 'q_new', mode: 'choose', options: [{ id: 'happy', label: 'Happy' }, { id: 'sad', label: 'Sad' }] }),
      );
      expect(fresh.options).toEqual([{ id: 'happy', label: 'Happy' }, { id: 'sad', label: 'Sad' }]);
    } finally {
      store.close();
    }
  });

  it('migrates a v2 database to v3 without losing rows', async () => {
    const file = path.join(dir, 'v2.db');

    // Build a database exactly as version 2 left it: the first two migrations,
    // user_version = 2, and one queue row written by the old column list.
    const old = new DatabaseSync(file);
    for (const [i, sql] of MIGRATIONS.slice(0, 2).entries()) {
      if (typeof sql !== 'string') throw new Error('the first two migrations are SQL');
      old.exec(sql);
      old.exec(`PRAGMA user_version = ${i + 1}`);
    }
    old
      .prepare(
        `INSERT INTO queues
           (id, owner_id, project, title, intro, mode, feedback, identity,
            order_mode, completion_json, status, share_token, created_at, closed_at)
         VALUES ('q_v2', 'local', 'sprites', 'Batch 07', NULL, 'single', 'optional',
                 'name_email', 'coverage', '{}', 'open', 'tok_v2', ?, NULL)`,
      )
      .run(T0);
    old.close();

    const store = new SqliteStore(file);
    try {
      const version = store.db.prepare('PRAGMA user_version').get() as { user_version: number | bigint };
      expect(Number(version.user_version)).toBe(MIGRATIONS.length);

      const q = await store.getQueue('q_v2');
      expect(q).toBeDefined();
      expect(q?.title).toBe('Batch 07');
      // 005 named the never-shared queue after its title.
      expect(q?.share_token).toBe('batch-07');
      // The new columns exist and read as null on a pre-existing row.
      expect(q?.prompt).toBeNull();
      expect(q?.target).toBeNull();

      // The migrated database still takes new queues carrying both fields.
      const fresh = await store.createQueue(newQueue({ id: 'q_v3', prompt: 'Ship it?', target: 5 }));
      expect(fresh.prompt).toBe('Ship it?');
      expect(fresh.target).toBe(5);
    } finally {
      await store.close();
    }
  });

  it('is a no-op when reopening an up-to-date database', async () => {
    const file = path.join(dir, 'current.db');
    const first = new SqliteStore(file);
    await first.createQueue(newQueue({ id: 'q_keep', prompt: 'Keep me', target: 3 }));
    await first.close();

    const second = new SqliteStore(file);
    try {
      const q = await second.getQueue('q_keep');
      expect(q?.prompt).toBe('Keep me');
      expect(q?.target).toBe(3);
    } finally {
      await second.close();
    }
  });
});
