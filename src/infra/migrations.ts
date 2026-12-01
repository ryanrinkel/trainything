/**
 * Schema migrations, applied by index against `PRAGMA user_version`.
 *
 * Migration 001 is design §9 verbatim, expressed as SQLite DDL. Never edit a
 * migration that has shipped; append a new one. A migration is a SQL string,
 * or a function when it has to look at the rows (005).
 */
import type { DatabaseSync } from 'node:sqlite';
import { isValidSlug, slugify, withSuffix } from '../core/slug.js';

export type Migration = string | ((db: DatabaseSync) => void);

/**
 * 005 — queues created before link names carry a random token. Name the ones
 * whose link was never handed out (no public_url) after their title, the way
 * `create` would today; a shared queue keeps its token, because that link is
 * out in the world and only the owner should decide to break it.
 */
function nameUnsharedQueues(db: DatabaseSync): void {
  const rows = db
    .prepare('SELECT id, title, share_token, public_url FROM queues ORDER BY created_at, id')
    .all() as { id: string; title: string; share_token: string | null; public_url: string | null }[];
  const taken = new Set(rows.map((r) => r.share_token).filter((t): t is string => t !== null));
  const rename = db.prepare('UPDATE queues SET share_token = ? WHERE id = ?');
  for (const row of rows) {
    if (row.public_url !== null) continue;
    if (row.share_token !== null && isValidSlug(row.share_token)) continue;
    const base = slugify(row.title);
    let slug = base;
    for (let n = 2; taken.has(slug); n++) slug = withSuffix(base, n);
    taken.add(slug);
    rename.run(slug, row.id);
  }
}

export const MIGRATIONS: Migration[] = [
  // 001 — design §9
  `
  CREATE TABLE queues (
    id              TEXT PRIMARY KEY,
    owner_id        TEXT NOT NULL,
    project         TEXT NOT NULL,
    title           TEXT NOT NULL,
    intro           TEXT,
    mode            TEXT NOT NULL,
    feedback        TEXT NOT NULL,
    identity        TEXT NOT NULL,
    order_mode      TEXT NOT NULL,
    completion_json TEXT NOT NULL,
    status          TEXT NOT NULL,
    share_token     TEXT UNIQUE,
    created_at      TEXT NOT NULL,
    closed_at       TEXT
  );

  CREATE TABLE cards (
    id        TEXT PRIMARY KEY,
    queue_id  TEXT NOT NULL REFERENCES queues(id),
    position  INTEGER NOT NULL,
    ref       TEXT NOT NULL,
    prompt    TEXT,
    meta_json TEXT NOT NULL
  );
  CREATE INDEX cards_queue_position ON cards(queue_id, position);

  CREATE TABLE items (
    id          TEXT PRIMARY KEY,
    card_id     TEXT NOT NULL REFERENCES cards(id),
    position    INTEGER NOT NULL,
    kind        TEXT NOT NULL,
    ref         TEXT NOT NULL,
    meta_json   TEXT NOT NULL,
    blob_sha    TEXT,
    text        TEXT,
    mime        TEXT,
    width       INTEGER,
    height      INTEGER,
    duration_ms INTEGER
  );
  CREATE INDEX items_card ON items(card_id);

  CREATE TABLE blobs (
    sha256     TEXT PRIMARY KEY,
    mime       TEXT NOT NULL,
    bytes      INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE reviewers (
    id           TEXT PRIMARY KEY,
    queue_id     TEXT NOT NULL REFERENCES queues(id),
    name         TEXT,
    email        TEXT,
    email_hash   TEXT NOT NULL,
    token_hash   TEXT,
    created_at   TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    UNIQUE(queue_id, email_hash)
  );

  CREATE TABLE judgments (
    id          TEXT PRIMARY KEY,
    card_id     TEXT NOT NULL REFERENCES cards(id),
    reviewer_id TEXT NOT NULL REFERENCES reviewers(id),
    verdict     TEXT NOT NULL,
    note        TEXT,
    ms          INTEGER,
    created_at  TEXT NOT NULL,
    UNIQUE(card_id, reviewer_id)
  );
  CREATE INDEX judgments_reviewer ON judgments(reviewer_id);
  `,
  // 002 — remember the last public URL so `share` can warn when a link died
  // with the daemon (design §14 q5, plan P4).
  `ALTER TABLE queues ADD COLUMN public_url TEXT;`,
  // 003 — queue-level default card prompt and soft per-reviewer target.
  // `db.exec` runs every statement in the string (migration 001 relies on it).
  `
  ALTER TABLE queues ADD COLUMN prompt TEXT;
  ALTER TABLE queues ADD COLUMN target INTEGER;
  `,
  // 004 — per-card label: the one piece of card metadata the reviewer is
  // meant to read (dogfood 2026-09-15: an emotion clip needs its emotion).
  `ALTER TABLE cards ADD COLUMN label TEXT;`,
  // 005 — link names for queues that predate them (2026-09-20).
  nameUnsharedQueues,
  // 006 — the three new modes (2026-09-21). `options_json` is the answer list
  // for choose and select, on the queue and overridable per card; `side` is
  // which column a match item sits in. Every one is nullable, so single and
  // pair rows written before today are already correct.
  //
  // `judgments.verdict` is deliberately untouched: a string verdict still goes
  // in raw and an array goes in as JSON text, which is why no data moves here.
  `
  ALTER TABLE queues ADD COLUMN options_json TEXT;
  ALTER TABLE cards  ADD COLUMN options_json TEXT;
  ALTER TABLE items  ADD COLUMN side TEXT;
  `,
  // 007 — the sign-off (2026-11-18): markdown the owner writes for the Done
  // screen, the mirror of `intro`. Nullable, so every older queue keeps the
  // stock thank-you.
  `ALTER TABLE queues ADD COLUMN outro TEXT;`,
];
