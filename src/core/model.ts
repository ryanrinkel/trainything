/**
 * Core model: types and zod schemas for TrainyThing.
 *
 * This file is the seam. Everything (store, routes, CLI, MCP, UI) imports
 * shapes from here. It must stay free of Node-only imports.
 *
 * Design reference: docs/DESIGN.md §6 (concepts), §8.8 (config surface),
 * §9 (data model), §11.3 (HTTP API).
 */
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Enumerations
// ---------------------------------------------------------------------------

export const MODES = ['single', 'pair'] as const;
export type Mode = (typeof MODES)[number];

export const FEEDBACKS = ['off', 'optional', 'on_reject', 'required'] as const;
export type Feedback = (typeof FEEDBACKS)[number];

export const IDENTITIES = ['name_email', 'anonymous'] as const;
export type Identity = (typeof IDENTITIES)[number];

export const ORDERS = ['coverage', 'fixed'] as const;
export type Order = (typeof ORDERS)[number];

export const ITEM_KINDS = ['image', 'text', 'audio', 'video', 'file'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export const QUEUE_STATUSES = ['open', 'closed'] as const;
export type QueueStatus = (typeof QUEUE_STATUSES)[number];

/** single mode: accept | reject | skip.  pair mode: a | b | skip. */
export const VERDICTS = ['accept', 'reject', 'skip', 'a', 'b'] as const;
export type Verdict = (typeof VERDICTS)[number];
export const SINGLE_VERDICTS = ['accept', 'reject', 'skip'] as const;
export const PAIR_VERDICTS = ['a', 'b', 'skip'] as const;

export const RESULT_FORMATS = ['json', 'labels', 'preferences', 'summary'] as const;
export type ResultFormat = (typeof RESULT_FORMATS)[number];

/** Why `next` returned done. */
export type DoneReason = 'seen_all' | 'min_reviews' | 'deadline' | 'closed';

// ---------------------------------------------------------------------------
// Queue configuration (design §8.8 — the nine fields)
// ---------------------------------------------------------------------------

export const CompletionSchema = z
  .object({
    min_reviews_per_card: z.number().int().positive().optional(),
    deadline: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export type Completion = z.infer<typeof CompletionSchema>;

/** Input to create a queue. Everything but `title` has a default. */
export const QueueConfigSchema = z
  .object({
    title: z.string().min(1),
    intro: z.string().optional(),
    mode: z.enum(MODES).default('single'),
    feedback: z.enum(FEEDBACKS).default('optional'),
    identity: z.enum(IDENTITIES).default('name_email'),
    order: z.enum(ORDERS).default('coverage'),
    completion: CompletionSchema.default({}),
    public: z.boolean().default(false),
    /** Free-text tag; the server defaults it to basename(cwd) of the *client* when omitted. */
    project: z.string().optional(),
    /** The question asked on every card unless the card carries its own `prompt`. */
    prompt: z.string().trim().min(1).optional(),
    /** Soft per-reviewer goal: after this many judgments the reviewer is thanked and may continue. Never makes the queue done. */
    target: z.number().int().positive().optional(),
    /**
     * Link name: the path of the review link and the queue's handle (`/r/jarvis-visualizer`).
     * Omitted: derived from the title, suffixed until free. `random`: an unguessable token.
     */
    slug: z.string().trim().min(1).optional(),
  })
  .strict();
export type QueueConfigInput = z.input<typeof QueueConfigSchema>;

/** Body of `POST /queues/:id/share`. A `slug` renames the link; the old one stops working. */
export const ShareRequestSchema = z.object({ slug: z.string().trim().min(1).optional() }).strict();
export type ShareRequest = z.infer<typeof ShareRequestSchema>;
export type QueueConfig = z.output<typeof QueueConfigSchema>;

// ---------------------------------------------------------------------------
// Stored rows (design §9)
// ---------------------------------------------------------------------------

export interface Queue {
  id: string;
  owner_id: string;
  project: string;
  title: string;
  intro: string | null;
  mode: Mode;
  feedback: Feedback;
  identity: Identity;
  order: Order;
  completion: Completion;
  /** Default per-card question (config `prompt`); cards may override. */
  prompt: string | null;
  /** Soft per-reviewer goal (config `target`). */
  target: number | null;
  status: QueueStatus;
  share_token: string | null;
  /** Last public (tunnel) URL handed out for this queue; lets `share` warn when the link changed. */
  public_url: string | null;
  created_at: string; // ISO 8601 UTC
  closed_at: string | null;
}

export interface Card {
  id: string;
  queue_id: string;
  position: number;
  ref: string;
  prompt: string | null;
  /** Shown to the reviewer above the media ("happy", "Mira, variant 3"); presentation only. */
  label: string | null;
  meta: Record<string, unknown>;
}

export interface Item {
  id: string;
  card_id: string;
  position: number;
  kind: ItemKind;
  ref: string;
  meta: Record<string, unknown>;
  blob_sha: string | null;
  text: string | null;
  mime: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
}

export interface CardWithItems extends Card {
  items: Item[];
}

export interface BlobMeta {
  sha256: string;
  mime: string;
  bytes: number;
  created_at: string;
}

export interface Reviewer {
  id: string;
  queue_id: string;
  name: string | null;
  email: string | null;
  email_hash: string; // sha256 of normalised email; for anonymous/local reviewers a random or fixed value
  token_hash: string | null;
  created_at: string;
  last_seen_at: string;
}

export interface Judgment {
  id: string;
  card_id: string;
  reviewer_id: string;
  verdict: Verdict;
  note: string | null;
  ms: number | null;
  created_at: string;
}

// ---------------------------------------------------------------------------
// Ingest input shapes (design §8.6) — what callers send; ingest turns these
// into NewCard[] (below) before the store sees them.
// ---------------------------------------------------------------------------

export const ItemInputSchema = z
  .object({
    kind: z.enum(ITEM_KINDS).optional(),
    /** local path, http(s) URL, or blob:<sha256> for a blob uploaded via POST /api/blobs */
    src: z.string().optional(),
    text: z.string().optional(),
    ref: z.string().optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type ItemInput = z.infer<typeof ItemInputSchema>;

/** Short form (one item, item fields at top level) or long form (`items: []`). */
export const CardInputSchema = z
  .object({
    ref: z.string().optional(),
    prompt: z.string().optional(),
    /** a heading the reviewer sees; unlike `ref` it is meant to be read */
    label: z.string().optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
    // short-form item fields
    kind: z.enum(ITEM_KINDS).optional(),
    src: z.string().optional(),
    text: z.string().optional(),
    // long form
    items: z.array(ItemInputSchema).optional(),
  })
  .strict();
export type CardInput = z.infer<typeof CardInputSchema>;

/**
 * Field mapping for `from`: turn each record of a JSON array / JSONL / CSV file
 * into a card. A value starting with `.` is a dot-path into the record
 * (`.line`, `.meta.chain_id`, `.turns[0].text`); anything else is a template
 * whose `{a.b}` placeholders are replaced with record values.
 */
export const ItemMapSchema = z
  .object({
    kind: z.enum(ITEM_KINDS).optional(),
    text: z.string().optional(),
    src: z.string().optional(),
    ref: z.string().optional(),
    meta: z.array(z.string()).optional(),
  })
  .strict();
export type ItemMap = z.infer<typeof ItemMapSchema>;

export const FieldMapSchema = z
  .object({
    /** path or template for the card ref; default: `.id` if present, else the 1-based record index */
    ref: z.string().optional(),
    /** path or template for a per-card prompt (the queue's default `prompt` applies otherwise) */
    prompt: z.string().optional(),
    /** path or template for a per-card label the reviewer sees above the media */
    label: z.string().optional(),
    kind: z.enum(ITEM_KINDS).optional(),
    /** single mode: the card's one item */
    text: z.string().optional(),
    src: z.string().optional(),
    /** dot-paths copied into `meta` under their last segment; `["*"]` copies the whole record */
    meta: z.array(z.string()).optional(),
    /** pair mode: two item specs instead of the top-level text/src */
    items: z.array(ItemMapSchema).min(1).max(2).optional(),
  })
  .strict();
export type FieldMap = z.infer<typeof FieldMapSchema>;

/** Sort key: a dot-path into the produced card (`ref`, `prompt`, `text`, `meta.confidence`). */
export const SortSpecSchema = z
  .object({ by: z.string().min(1), order: z.enum(['asc', 'desc']).default('asc') })
  .strict();
export type SortSpec = z.infer<typeof SortSpecSchema>;

/** Body of POST /api/queues/:id/cards. Exactly one of paths / manifest / cards / from. */
export const AddCardsRequestSchema = z
  .object({
    /** Any JSON array (or object + `select`), JSONL, or CSV file, mapped with `map`. */
    from: z.string().optional(),
    /** dot-path to the array inside a JSON object, e.g. `data.pairs` */
    select: z.string().optional(),
    map: FieldMapSchema.optional(),
    /** Applied to the produced cards, in order, before `limit`. Works with every source. */
    sort: z.array(SortSpecSchema).optional(),
    /** Keep only the first N cards (after sort). */
    limit: z.number().int().positive().optional(),
    /** Keep a uniform random sample of N cards (after sort, instead of limit when both given: sample wins). */
    sample: z.number().int().positive().optional(),
    /** Absolute paths or globs; expanded server-side relative to `cwd`. */
    paths: z.array(z.string()).optional(),
    /** Path to a JSONL manifest; relative `src` inside resolve against the manifest's directory. */
    manifest: z.string().optional(),
    cards: z.array(CardInputSchema).optional(),
    /** The client's working directory, used to resolve relative paths. Defaults to the server's cwd. */
    cwd: z.string().optional(),
  })
  .strict();
export type AddCardsRequest = z.infer<typeof AddCardsRequestSchema>;

export interface AddCardsResponse {
  added: number;
  total: number;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// New-row shapes handed to Store (ids are generated by the caller via core/ids)
// ---------------------------------------------------------------------------

export type NewQueue = Omit<Queue, 'status' | 'closed_at' | 'public_url'>;

export interface NewItem {
  id: string;
  kind: ItemKind;
  ref: string;
  meta: Record<string, unknown>;
  blob_sha: string | null;
  text: string | null;
  mime: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
}

export interface NewCard {
  id: string;
  ref: string;
  prompt: string | null;
  label: string | null;
  meta: Record<string, unknown>;
  items: NewItem[];
}

export interface NewReviewer {
  id: string;
  queue_id: string;
  name: string | null;
  email: string | null;
  email_hash: string;
  created_at: string;
}

export interface NewJudgment {
  id: string;
  card_id: string;
  reviewer_id: string;
  verdict: Verdict;
  note: string | null;
  ms: number | null;
  created_at: string;
}

// ---------------------------------------------------------------------------
// Owner-facing API shapes (design §8.4, §11.3)
// ---------------------------------------------------------------------------

export interface QueueCounts {
  cards: number;
  /** cards with at least one judgment */
  judged: number;
  /** total judgments */
  judgments: number;
  reviewers: number;
  /** min judgments on any card (0 when there are no cards) */
  min_per_card: number;
  /** mean judgments per card (0 when there are no cards) */
  mean_per_card: number;
}

export interface QueueStatusResponse {
  queue_id: string;
  status: QueueStatus;
  cards: number;
  judged: number;
  judgments: number;
  reviewers: number;
  /** mean judgments per card, 2 dp */
  coverage: number;
  min_per_card: number;
  done: boolean;
  reason: DoneReason | null;
  contested: number;
  share_url: string | null;
  local_url: string;
}

export interface QueueListEntry {
  queue_id: string;
  /** the link name — what `/r/<slug>` and every CLI command accept */
  slug: string | null;
  title: string;
  project: string;
  status: QueueStatus;
  progress: { cards: number; judged: number; reviewers: number; contested: number; done: boolean };
  created_at: string;
  /** latest judgment or reviewer visit, or null when nobody has arrived yet (plan §12 D1) */
  last_activity_at: string | null;
}

export interface CreateQueueResponse {
  queue_id: string;
  local_url: string;
  share_url: string | null;
  queue: Queue;
}

export interface ShareResponse {
  share_url: string;
  /** true when a previously issued public URL is no longer valid */
  changed: boolean;
}

// ---------------------------------------------------------------------------
// Owner dashboard (plan §12): the fourth client over the same HTTP API.
// ---------------------------------------------------------------------------

/**
 * Body of `PATCH /api/queues/:id` (plan §12 D2). Every field is optional and
 * only the fields present are changed; `null` clears a nullable one. `mode`
 * and `order` are accepted only while the queue has no cards (409 otherwise:
 * changing them mid-review would corrupt the data). `status` never travels
 * here — `close` and `reopen` own it.
 */
export const QueuePatchSchema = z
  .object({
    title: z.string().trim().min(1).optional(),
    intro: z.string().nullable().optional(),
    prompt: z.string().trim().min(1).nullable().optional(),
    feedback: z.enum(FEEDBACKS).optional(),
    identity: z.enum(IDENTITIES).optional(),
    target: z.number().int().positive().nullable().optional(),
    completion: CompletionSchema.optional(),
    /** Renames the link (same rules as `share --slug`); the old path stops resolving. */
    slug: z.string().trim().min(1).optional(),
    mode: z.enum(MODES).optional(),
    order: z.enum(ORDERS).optional(),
  })
  .strict();
export type QueuePatch = z.infer<typeof QueuePatchSchema>;

/** What the store changes on a PATCH — the settings, never the link or the status. */
export type QueueUpdate = Partial<
  Pick<Queue, 'title' | 'intro' | 'prompt' | 'feedback' | 'identity' | 'target' | 'completion' | 'mode' | 'order'>
>;

export interface PatchQueueResponse {
  queue: Queue;
  local_url: string;
  share_url: string | null;
  /** true when the slug changed, so the review link handed out before is dead */
  link_changed: boolean;
}

/** `POST /api/queues/:id/reopen` and `POST /api/queues/:id/close` both answer with the row. */
export interface ReopenResponse {
  queue: Queue;
}

/** `POST /api/owner/session`: the owner cookie was set; nothing secret in the body. */
export interface OwnerSessionResponse {
  ok: true;
  expires_at: string;
}

// ---------------------------------------------------------------------------
// Reviewer-facing API shapes (design §7, §11.3) — the SPA builds on these.
// ---------------------------------------------------------------------------

export interface ReviewerItem {
  id: string;
  kind: ItemKind;
  ref: string;
  text: string | null;
  mime: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  bytes: number | null;
  meta: Record<string, unknown>;
  /** `/api/r/:token/media/:item_id` for blob-backed items; null for inline text */
  media_url: string | null;
}

export interface ReviewerCard {
  id: string;
  ref: string;
  prompt: string | null;
  label: string | null;
  meta: Record<string, unknown>;
  items: ReviewerItem[];
}

export interface ReviewerProgress {
  /** this reviewer's judgments in this queue */
  judged: number;
  /** cards in the queue */
  total: number;
  /** soft per-reviewer goal, or null; presentation only, never gates `next` */
  target: number | null;
}

/** GET /api/r/:token */
export interface ReviewerQueueMeta {
  queue_id: string;
  title: string;
  intro: string | null;
  mode: Mode;
  feedback: Feedback;
  identity: Identity;
  status: QueueStatus;
  total: number;
  /** the queue's default question, shown on the landing page ("You'll be asked: …") */
  prompt: string | null;
  /** soft per-reviewer goal, or null */
  target: number | null;
  /** present when a valid reviewer cookie accompanied the request */
  reviewer: { id: string; name: string | null; judged: number } | null;
}

export const JoinRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    email: z.string().trim().email().max(320).optional(),
  })
  .strict();
export type JoinRequest = z.infer<typeof JoinRequestSchema>;

export interface JoinResponse {
  reviewer: { id: string; name: string | null; judged: number };
}

export type NextResponse =
  | { done: false; card: ReviewerCard; progress: ReviewerProgress }
  | { done: true; reason: DoneReason; progress: ReviewerProgress };

export const JudgeRequestSchema = z
  .object({
    card_id: z.string().min(1),
    verdict: z.enum(VERDICTS),
    note: z.string().max(10_000).optional(),
    ms: z.number().int().nonnegative().optional(),
  })
  .strict();
export type JudgeRequest = z.infer<typeof JudgeRequestSchema>;

export interface JudgeResponse {
  judgment_id: string;
  progress: ReviewerProgress;
}

// ---------------------------------------------------------------------------
// Results (design §10)
// ---------------------------------------------------------------------------

export interface CardSummary {
  accept: number;
  reject: number;
  skip: number;
  a: number;
  b: number;
  /** non-skip judgments */
  n: number;
  consensus: 'accept' | 'reject' | 'a' | 'b' | 'contested' | null;
  /** share of non-skip judgments agreeing with consensus; 0 when n = 0 */
  agreement: number;
  contested: boolean;
}

export interface ResultsItem {
  id: string;
  kind: ItemKind;
  ref: string;
  /** relative `blobs/<sha><ext>` when written with --out, else absolute local path; null for inline text */
  src: string | null;
  text: string | null;
  mime: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  meta: Record<string, unknown>;
}

export interface ResultsJudgment {
  reviewer: string;
  verdict: Verdict;
  note: string | null;
  ms: number | null;
  at: string;
}

export interface ResultsCard {
  id: string;
  ref: string;
  prompt: string | null;
  label: string | null;
  meta: Record<string, unknown>;
  items: ResultsItem[];
  judgments: ResultsJudgment[];
  summary: CardSummary;
}

export interface ResultsReviewer {
  id: string;
  name: string | null;
  email: string | null;
  judged: number;
  first_at: string | null;
  last_at: string | null;
}

export interface ResultsDocument {
  trainything: '1';
  queue: {
    id: string;
    /** the link name; null only for queues older than slugs */
    slug: string | null;
    title: string;
    mode: Mode;
    intro: string | null;
    feedback: Feedback;
    identity: Identity;
    order: Order;
    completion: Completion;
    prompt: string | null;
    target: number | null;
    status: QueueStatus;
    created_at: string;
    closed_at: string | null;
    project: string;
  };
  reviewers: ResultsReviewer[];
  cards: ResultsCard[];
  summary: {
    cards: number;
    judged: number;
    reviewers: number;
    accept: number;
    reject: number;
    skip: number;
    a: number;
    b: number;
    contested: number;
    notes: number;
  };
}

/** One line of labels.jsonl */
export interface LabelLine {
  ref: string;
  verdict: 'accept' | 'reject' | 'contested' | 'a' | 'b' | 'unjudged';
  accept: number;
  reject: number;
  skip: number;
  n: number;
  contested: boolean;
  notes: string[];
}

/** One line of preferences.jsonl (pair mode) */
export interface PreferenceLine {
  ref: string;
  prompt: string | null;
  chosen: { ref: string; src: string | null; text: string | null };
  rejected: { ref: string; src: string | null; text: string | null };
  agreement: number;
  n: number;
  contested?: boolean;
}

// ---------------------------------------------------------------------------
// Errors shared across layers
// ---------------------------------------------------------------------------

export class DuplicateJudgmentError extends Error {
  constructor(public card_id: string, public reviewer_id: string) {
    super(`reviewer ${reviewer_id} already judged card ${card_id}`);
    this.name = 'DuplicateJudgmentError';
  }
}

export class NotFoundError extends Error {
  constructor(what: string, id: string) {
    super(`${what} not found: ${id}`);
    this.name = 'NotFoundError';
  }
}

export class ValidationError extends Error {
  constructor(message: string, public details?: unknown) {
    super(message);
    this.name = 'ValidationError';
  }
}

/** A name the owner chose is already in use (409). */
export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}
