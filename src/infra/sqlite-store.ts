/**
 * Store over `node:sqlite` (plan §3: no native dependency, so `npx -y
 * trainything` cannot fail at install time).
 *
 * Everything SQL lives here. `src/core` never sees a row.
 */
import { DatabaseSync } from 'node:sqlite';
import {
  DuplicateJudgmentError,
  NotFoundError,
  type BlobMeta,
  type CardWithItems,
  type Completion,
  type Feedback,
  type Identity,
  type Item,
  type ItemKind,
  type Judgment,
  type Mode,
  type NewCard,
  type NewJudgment,
  type NewQueue,
  type NewReviewer,
  type Option,
  type Order,
  type Queue,
  type QueueCounts,
  type QueueStatus,
  type QueueUpdate,
  type Reviewer,
  type Side,
  type Verdict,
} from '../core/model.js';
import type { Store } from '../core/store.js';
import { MIGRATIONS } from './migrations.js';

type Row = Record<string, unknown>;

/** SQLITE_CONSTRAINT_UNIQUE */
const SQLITE_CONSTRAINT_UNIQUE = 2067;
/** SQLITE_CONSTRAINT_PRIMARYKEY */
const SQLITE_CONSTRAINT_PRIMARYKEY = 1555;

function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { errcode?: unknown; message?: unknown };
  if (e.errcode === SQLITE_CONSTRAINT_UNIQUE || e.errcode === SQLITE_CONSTRAINT_PRIMARYKEY) return true;
  return typeof e.message === 'string' && e.message.includes('UNIQUE constraint failed');
}

// --- row coercion ----------------------------------------------------------
// node:sqlite hands back `Record<string, SQLOutputValue>` objects (null
// prototype in some Node versions). Nothing here leaks a raw row: every getter
// below builds a fresh plain object.

function str(v: unknown): string {
  return typeof v === 'string' ? v : String(v);
}
function strOrNull(v: unknown): string | null {
  return v === null || v === undefined ? null : str(v);
}
function num(v: unknown): number {
  return typeof v === 'bigint' ? Number(v) : Number(v);
}
function numOrNull(v: unknown): number | null {
  return v === null || v === undefined ? null : num(v);
}
function json(v: unknown): Record<string, unknown> {
  if (v === null || v === undefined) return {};
  const parsed: unknown = JSON.parse(str(v));
  return typeof parsed === 'object' && parsed !== null ? { ...(parsed as Record<string, unknown>) } : {};
}
/** `options_json` -> Option[]; null / a non-array / unparsable text -> null. */
function options(v: unknown): Option[] | null {
  if (v === null || v === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(str(v));
  } catch {
    return null;
  }
  return Array.isArray(parsed) ? (parsed as Option[]) : null;
}

/**
 * The verdict column stays TEXT (plan-modes §2.3). A single-string verdict is
 * stored raw — so every row written before today reads back unchanged, and
 * `WHERE verdict = 'accept'` still works — and an array verdict is stored as
 * JSON. A stored value that starts with `[` is therefore the array case; if it
 * somehow will not parse, it reads back as the string it is rather than
 * throwing on a row the owner can still see.
 */
function verdict(v: unknown): Verdict {
  const raw = str(v);
  if (!raw.startsWith('[')) return raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Verdict) : raw;
  } catch {
    return raw;
  }
}

/** The inverse of `verdict`: a string as itself, anything else as JSON. */
export function storedVerdict(v: Verdict): string {
  return typeof v === 'string' ? v : JSON.stringify(v);
}

function completion(v: unknown): Completion {
  const parsed = json(v);
  const out: Completion = {};
  if (typeof parsed['min_reviews_per_card'] === 'number') out.min_reviews_per_card = parsed['min_reviews_per_card'];
  if (typeof parsed['deadline'] === 'string') out.deadline = parsed['deadline'];
  return out;
}

function toQueue(r: Row): Queue {
  return {
    id: str(r['id']),
    owner_id: str(r['owner_id']),
    project: str(r['project']),
    title: str(r['title']),
    intro: strOrNull(r['intro']),
    outro: strOrNull(r['outro']),
    mode: str(r['mode']) as Mode,
    feedback: str(r['feedback']) as Feedback,
    identity: str(r['identity']) as Identity,
    order: str(r['order_mode']) as Order,
    completion: completion(r['completion_json']),
    options: options(r['options_json']),
    prompt: strOrNull(r['prompt']),
    target: numOrNull(r['target']),
    status: str(r['status']) as QueueStatus,
    share_token: strOrNull(r['share_token']),
    public_url: strOrNull(r['public_url']),
    created_at: str(r['created_at']),
    closed_at: strOrNull(r['closed_at']),
  };
}

function toItem(r: Row): Item {
  return {
    id: str(r['id']),
    card_id: str(r['card_id']),
    position: num(r['position']),
    kind: str(r['kind']) as ItemKind,
    ref: str(r['ref']),
    side: strOrNull(r['side']) as Side | null,
    meta: json(r['meta_json']),
    blob_sha: strOrNull(r['blob_sha']),
    text: strOrNull(r['text']),
    mime: strOrNull(r['mime']),
    width: numOrNull(r['width']),
    height: numOrNull(r['height']),
    duration_ms: numOrNull(r['duration_ms']),
  };
}

function toReviewer(r: Row): Reviewer {
  return {
    id: str(r['id']),
    queue_id: str(r['queue_id']),
    name: strOrNull(r['name']),
    email: strOrNull(r['email']),
    email_hash: str(r['email_hash']),
    token_hash: strOrNull(r['token_hash']),
    created_at: str(r['created_at']),
    last_seen_at: str(r['last_seen_at']),
  };
}

function toJudgment(r: Row): Judgment {
  return {
    id: str(r['id']),
    card_id: str(r['card_id']),
    reviewer_id: str(r['reviewer_id']),
    verdict: verdict(r['verdict']),
    note: strOrNull(r['note']),
    ms: numOrNull(r['ms']),
    created_at: str(r['created_at']),
  };
}

// ---------------------------------------------------------------------------

export class SqliteStore implements Store {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    if (path !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.migrate();
  }

  private migrate(): void {
    const row = this.db.prepare('PRAGMA user_version').get() as Row | undefined;
    let version = row ? num(row['user_version']) : 0;
    for (const migration of MIGRATIONS.slice(version)) {
      this.db.exec('BEGIN');
      try {
        if (typeof migration === 'string') this.db.exec(migration);
        else migration(this.db);
        version += 1;
        // user_version does not accept bound parameters.
        this.db.exec(`PRAGMA user_version = ${version}`);
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // --- queues --------------------------------------------------------------

  async createQueue(q: NewQueue): Promise<Queue> {
    this.db
      .prepare(
        `INSERT INTO queues
           (id, owner_id, project, title, intro, outro, mode, feedback, identity,
            order_mode, completion_json, options_json, prompt, target, status,
            share_token, created_at, closed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, NULL)`,
      )
      .run(
        q.id,
        q.owner_id,
        q.project,
        q.title,
        q.intro,
        q.outro,
        q.mode,
        q.feedback,
        q.identity,
        q.order,
        JSON.stringify(q.completion ?? {}),
        q.options === null ? null : JSON.stringify(q.options),
        q.prompt,
        q.target,
        q.share_token,
        q.created_at,
      );
    const created = await this.getQueue(q.id);
    if (!created) throw new NotFoundError('queue', q.id);
    return created;
  }

  async getQueue(id: string): Promise<Queue | undefined> {
    const row = this.db.prepare('SELECT * FROM queues WHERE id = ?').get(id) as Row | undefined;
    return row ? toQueue(row) : undefined;
  }

  async getQueueByShareToken(token: string): Promise<Queue | undefined> {
    const row = this.db.prepare('SELECT * FROM queues WHERE share_token = ?').get(token) as Row | undefined;
    return row ? toQueue(row) : undefined;
  }

  async listQueues(filter?: { project?: string }): Promise<Queue[]> {
    const rows =
      filter?.project === undefined
        ? (this.db.prepare('SELECT * FROM queues ORDER BY created_at DESC, id DESC').all() as Row[])
        : (this.db
            .prepare('SELECT * FROM queues WHERE project = ? ORDER BY created_at DESC, id DESC')
            .all(filter.project) as Row[]);
    return rows.map(toQueue);
  }

  async closeQueue(id: string, closedAt: string): Promise<Queue> {
    const existing = await this.getQueue(id);
    if (!existing) throw new NotFoundError('queue', id);
    this.db
      .prepare(`UPDATE queues SET status = 'closed', closed_at = COALESCE(closed_at, ?) WHERE id = ?`)
      .run(closedAt, id);
    const closed = await this.getQueue(id);
    if (!closed) throw new NotFoundError('queue', id);
    return closed;
  }

  async reopenQueue(id: string): Promise<Queue> {
    const existing = await this.getQueue(id);
    if (!existing) throw new NotFoundError('queue', id);
    // Idempotent: an open queue is already in this state.
    this.db.prepare(`UPDATE queues SET status = 'open', closed_at = NULL WHERE id = ?`).run(id);
    const reopened = await this.getQueue(id);
    if (!reopened) throw new NotFoundError('queue', id);
    return reopened;
  }

  async updateQueue(id: string, update: QueueUpdate): Promise<Queue> {
    const existing = await this.getQueue(id);
    if (!existing) throw new NotFoundError('queue', id);

    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    const put = (column: string, value: string | number | null): void => {
      sets.push(`${column} = ?`);
      values.push(value);
    };
    // Spelled out rather than looped: the column names are not the field
    // names (`order` is `order_mode`), and `completion` is stored as JSON.
    if (update.title !== undefined) put('title', update.title);
    if (update.intro !== undefined) put('intro', update.intro);
    if (update.outro !== undefined) put('outro', update.outro);
    if (update.prompt !== undefined) put('prompt', update.prompt);
    if (update.feedback !== undefined) put('feedback', update.feedback);
    if (update.identity !== undefined) put('identity', update.identity);
    if (update.target !== undefined) put('target', update.target);
    if (update.completion !== undefined) put('completion_json', JSON.stringify(update.completion));
    if (update.options !== undefined) put('options_json', update.options === null ? null : JSON.stringify(update.options));
    if (update.mode !== undefined) put('mode', update.mode);
    if (update.order !== undefined) put('order_mode', update.order);
    if (sets.length === 0) return existing;

    this.db.prepare(`UPDATE queues SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    const updated = await this.getQueue(id);
    if (!updated) throw new NotFoundError('queue', id);
    return updated;
  }

  async setShareToken(id: string, token: string): Promise<void> {
    const res = this.db.prepare('UPDATE queues SET share_token = ? WHERE id = ?').run(token, id);
    if (num(res.changes) === 0) throw new NotFoundError('queue', id);
  }

  async setPublicUrl(id: string, url: string | null): Promise<void> {
    const res = this.db.prepare('UPDATE queues SET public_url = ? WHERE id = ?').run(url, id);
    if (num(res.changes) === 0) throw new NotFoundError('queue', id);
  }

  // --- cards & items -------------------------------------------------------

  async addCards(queueId: string, cards: NewCard[]): Promise<void> {
    if (cards.length === 0) {
      const exists = this.db.prepare('SELECT 1 FROM queues WHERE id = ?').get(queueId);
      if (!exists) throw new NotFoundError('queue', queueId);
      return;
    }
    const exists = this.db.prepare('SELECT 1 FROM queues WHERE id = ?').get(queueId);
    if (!exists) throw new NotFoundError('queue', queueId);

    const insertCard = this.db.prepare(
      `INSERT INTO cards (id, queue_id, position, ref, prompt, label, options_json, meta_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertItem = this.db.prepare(
      `INSERT INTO items
         (id, card_id, position, kind, ref, side, meta_json, blob_sha, text, mime, width, height, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    this.tx(() => {
      const maxRow = this.db.prepare('SELECT MAX(position) AS m FROM cards WHERE queue_id = ?').get(queueId) as
        | Row
        | undefined;
      const start = maxRow && maxRow['m'] !== null && maxRow['m'] !== undefined ? num(maxRow['m']) + 1 : 0;
      cards.forEach((card, i) => {
        insertCard.run(
          card.id,
          queueId,
          start + i,
          card.ref,
          card.prompt,
          card.label,
          card.options === null ? null : JSON.stringify(card.options),
          JSON.stringify(card.meta ?? {}),
        );
        card.items.forEach((item, j) => {
          insertItem.run(
            item.id,
            card.id,
            j,
            item.kind,
            item.ref,
            item.side,
            JSON.stringify(item.meta ?? {}),
            item.blob_sha,
            item.text,
            item.mime,
            item.width,
            item.height,
            item.duration_ms,
          );
        });
      });
    });
  }

  private itemsFor(cardIds: string[]): Map<string, Item[]> {
    const byCard = new Map<string, Item[]>();
    for (const id of cardIds) byCard.set(id, []);
    if (cardIds.length === 0) return byCard;
    const placeholders = cardIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(`SELECT * FROM items WHERE card_id IN (${placeholders}) ORDER BY card_id, position ASC`)
      .all(...cardIds) as Row[];
    for (const row of rows) {
      const item = toItem(row);
      byCard.get(item.card_id)?.push(item);
    }
    return byCard;
  }

  private withItems(cardRows: Row[]): CardWithItems[] {
    const ids = cardRows.map((r) => str(r['id']));
    const items = this.itemsFor(ids);
    return cardRows.map((r) => {
      const id = str(r['id']);
      return {
        id,
        queue_id: str(r['queue_id']),
        position: num(r['position']),
        ref: str(r['ref']),
        prompt: strOrNull(r['prompt']),
        label: strOrNull(r['label']),
        options: options(r['options_json']),
        meta: json(r['meta_json']),
        items: items.get(id) ?? [],
      };
    });
  }

  async cardsForQueue(queueId: string): Promise<CardWithItems[]> {
    const rows = this.db
      .prepare('SELECT * FROM cards WHERE queue_id = ? ORDER BY position ASC')
      .all(queueId) as Row[];
    return this.withItems(rows);
  }

  async getCard(cardId: string): Promise<CardWithItems | undefined> {
    const row = this.db.prepare('SELECT * FROM cards WHERE id = ?').get(cardId) as Row | undefined;
    if (!row) return undefined;
    return this.withItems([row])[0];
  }

  async itemInQueue(queueId: string, itemId: string): Promise<Item | undefined> {
    const row = this.db
      .prepare(
        `SELECT i.* FROM items i JOIN cards c ON c.id = i.card_id
         WHERE i.id = ? AND c.queue_id = ?`,
      )
      .get(itemId, queueId) as Row | undefined;
    return row ? toItem(row) : undefined;
  }

  // --- blobs ---------------------------------------------------------------

  async putBlobMeta(meta: BlobMeta): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO blobs (sha256, mime, bytes, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(sha256) DO NOTHING`,
      )
      .run(meta.sha256, meta.mime, meta.bytes, meta.created_at);
  }

  async getBlobMeta(sha256: string): Promise<BlobMeta | undefined> {
    const row = this.db.prepare('SELECT * FROM blobs WHERE sha256 = ?').get(sha256) as Row | undefined;
    if (!row) return undefined;
    return {
      sha256: str(row['sha256']),
      mime: str(row['mime']),
      bytes: num(row['bytes']),
      created_at: str(row['created_at']),
    };
  }

  // --- reviewers -----------------------------------------------------------

  async upsertReviewer(r: NewReviewer): Promise<Reviewer> {
    this.db
      .prepare(
        `INSERT INTO reviewers (id, queue_id, name, email, email_hash, token_hash, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
         ON CONFLICT(queue_id, email_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
      )
      .run(r.id, r.queue_id, r.name, r.email, r.email_hash, r.created_at, r.created_at);
    const row = this.db
      .prepare('SELECT * FROM reviewers WHERE queue_id = ? AND email_hash = ?')
      .get(r.queue_id, r.email_hash) as Row | undefined;
    if (!row) throw new NotFoundError('reviewer', r.id);
    return toReviewer(row);
  }

  async getReviewer(id: string): Promise<Reviewer | undefined> {
    const row = this.db.prepare('SELECT * FROM reviewers WHERE id = ?').get(id) as Row | undefined;
    return row ? toReviewer(row) : undefined;
  }

  async touchReviewer(id: string, at: string): Promise<void> {
    this.db.prepare('UPDATE reviewers SET last_seen_at = ? WHERE id = ?').run(at, id);
  }

  async reviewersForQueue(queueId: string): Promise<Reviewer[]> {
    const rows = this.db
      .prepare('SELECT * FROM reviewers WHERE queue_id = ? ORDER BY created_at ASC, id ASC')
      .all(queueId) as Row[];
    return rows.map(toReviewer);
  }

  // --- serving -------------------------------------------------------------

  async nextCardFor(
    queueId: string,
    reviewerId: string,
    order: Order,
    pick: { exclude?: readonly string[]; prefer?: string } = {},
  ): Promise<CardWithItems | undefined> {
    const exclude = pick.exclude ?? [];
    const orderBy =
      order === 'fixed'
        ? 'c.position ASC'
        : '(SELECT COUNT(*) FROM judgments j2 WHERE j2.card_id = c.id) ASC, (c.id = ?) DESC, RANDOM()';
    const notIn = exclude.length === 0 ? '' : `AND c.id NOT IN (${exclude.map(() => '?').join(', ')})`;
    const params: string[] = [queueId, reviewerId, ...exclude];
    if (order !== 'fixed') params.push(pick.prefer ?? '');
    const row = this.db
      .prepare(
        `SELECT c.* FROM cards c
         WHERE c.queue_id = ?
           AND NOT EXISTS (SELECT 1 FROM judgments j WHERE j.card_id = c.id AND j.reviewer_id = ?)
           ${notIn}
         ORDER BY ${orderBy}
         LIMIT 1`,
      )
      .get(...params) as Row | undefined;
    if (!row) return undefined;
    return this.withItems([row])[0];
  }

  // --- judgments -----------------------------------------------------------

  async insertJudgment(j: NewJudgment): Promise<Judgment> {
    try {
      this.db
        .prepare(
          `INSERT INTO judgments (id, card_id, reviewer_id, verdict, note, ms, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(j.id, j.card_id, j.reviewer_id, storedVerdict(j.verdict), j.note, j.ms, j.created_at);
    } catch (err) {
      if (isUniqueViolation(err)) throw new DuplicateJudgmentError(j.card_id, j.reviewer_id);
      throw err;
    }
    const row = this.db.prepare('SELECT * FROM judgments WHERE id = ?').get(j.id) as Row | undefined;
    if (!row) throw new NotFoundError('judgment', j.id);
    return toJudgment(row);
  }

  async deleteLatestJudgment(cardId: string, reviewerId: string): Promise<boolean> {
    // One statement: the row goes only when it is this reviewer's newest
    // judgment in the card's queue, so a stale client can never take back an
    // older verdict (plan-note §5.1). No clock. Ids are random, so equal
    // timestamps fall back to insertion order (rowid).
    const res = this.db
      .prepare(
        `DELETE FROM judgments
         WHERE card_id = ? AND reviewer_id = ?
           AND id = (
             SELECT j.id FROM judgments j JOIN cards c ON c.id = j.card_id
             WHERE j.reviewer_id = ?
               AND c.queue_id = (SELECT queue_id FROM cards WHERE id = ?)
             ORDER BY j.created_at DESC, j.rowid DESC
             LIMIT 1
           )`,
      )
      .run(cardId, reviewerId, reviewerId, cardId);
    return num(res.changes) > 0;
  }

  async judgmentsForQueue(queueId: string): Promise<Judgment[]> {
    const rows = this.db
      .prepare(
        `SELECT j.* FROM judgments j JOIN cards c ON c.id = j.card_id
         WHERE c.queue_id = ?
         ORDER BY j.created_at ASC, j.id ASC`,
      )
      .all(queueId) as Row[];
    return rows.map(toJudgment);
  }

  async judgedCountForReviewer(queueId: string, reviewerId: string): Promise<number> {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM judgments j JOIN cards c ON c.id = j.card_id
         WHERE c.queue_id = ? AND j.reviewer_id = ?`,
      )
      .get(queueId, reviewerId) as Row | undefined;
    return row ? num(row['n']) : 0;
  }

  async countsForQueue(queueId: string): Promise<QueueCounts> {
    const row = this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM cards c WHERE c.queue_id = ?) AS cards,
           (SELECT COUNT(*) FROM cards c WHERE c.queue_id = ?
              AND EXISTS (SELECT 1 FROM judgments j WHERE j.card_id = c.id)) AS judged,
           (SELECT COUNT(*) FROM judgments j JOIN cards c ON c.id = j.card_id
              WHERE c.queue_id = ?) AS judgments,
           (SELECT COUNT(DISTINCT j.reviewer_id) FROM judgments j JOIN cards c ON c.id = j.card_id
              WHERE c.queue_id = ?) AS reviewers,
           (SELECT MIN(n) FROM (
              SELECT (SELECT COUNT(*) FROM judgments j WHERE j.card_id = c.id) AS n
              FROM cards c WHERE c.queue_id = ?)) AS min_per_card`,
      )
      .get(queueId, queueId, queueId, queueId, queueId) as Row | undefined;

    const cards = row ? num(row['cards']) : 0;
    const judgments = row ? num(row['judgments']) : 0;
    return {
      cards,
      judged: row ? num(row['judged']) : 0,
      judgments,
      reviewers: row ? num(row['reviewers']) : 0,
      min_per_card: cards === 0 ? 0 : (row ? numOrNull(row['min_per_card']) ?? 0 : 0),
      mean_per_card: cards === 0 ? 0 : Math.round((judgments / cards) * 100) / 100,
    };
  }

  async lastActivityForQueue(queueId: string): Promise<string | null> {
    // ISO-8601 UTC strings are fixed width, so MAX() over them is chronological.
    const row = this.db
      .prepare(
        `SELECT MAX(at) AS at FROM (
           SELECT MAX(j.created_at) AS at FROM judgments j JOIN cards c ON c.id = j.card_id
             WHERE c.queue_id = ?
           UNION ALL
           SELECT MAX(r.last_seen_at) AS at FROM reviewers r WHERE r.queue_id = ?
         )`,
      )
      .get(queueId, queueId) as Row | undefined;
    return row ? strOrNull(row['at']) : null;
  }

  // --- lifecycle -----------------------------------------------------------

  async close(): Promise<void> {
    this.db.close();
  }
}
