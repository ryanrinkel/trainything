-- The demo queue's tally (D1 database `trainything-try`, bound as TRY): two counters, nothing else.
--   npx wrangler d1 execute trainything-try --remote --file=schema.sql
CREATE TABLE IF NOT EXISTS tally (
  card   TEXT NOT NULL,
  answer TEXT NOT NULL,
  n      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (card, answer)
);
