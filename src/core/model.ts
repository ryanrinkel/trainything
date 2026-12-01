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

/**
 * The judgment shapes (plan-modes §1.1). Each is a gesture a stranger already
 * knows, and each yields a training-data shape the others cannot:
 *
 *   single  yes / no                  binary label
 *   pair    this or that              preference pair
 *   choose  pick one of N             class label + distribution
 *   select  pick any of N             multi-label
 *   match   pair left items to right  alignment
 *
 * `rank` and `write` are named in the design and not built.
 */
export const MODES = ['single', 'pair', 'choose', 'select', 'match'] as const;
export type Mode = (typeof MODES)[number];

/** The modes whose cards carry a closed set of answers (plan-modes §2.1). */
export const OPTION_MODES = ['choose', 'select'] as const;
export function usesOptions(mode: Mode): boolean {
  return mode === 'choose' || mode === 'select';
}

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

/**
 * `match`: which column an item is in. Left items are the ones placed; right
 * items are the targets. A left item joins at most one pair, a right item may
 * serve several — so "assign each line to a speaker" works, and one-to-one
 * falls out when the reviewer does it that way.
 */
export const SIDES = ['left', 'right'] as const;
export type Side = (typeof SIDES)[number];
/** At most this many items per side: the ceiling a 400 px phone can show (plan-modes §2.2). */
export const MAX_ITEMS_PER_SIDE = 6;

/**
 * What one reviewer said about one card (plan-modes §2.3).
 *
 *   single, pair   a string, as it always was
 *   choose         an option id
 *   select         option ids; `[]` is "none of these"
 *   match          `[left ref, right ref]` pairs; `[]` is "none placed"
 *
 * `"skip"` is a valid string verdict in every mode and never votes. Storage is
 * unchanged: `judgments.verdict` is TEXT, a string goes in raw and an array as
 * JSON, so no old row had to move.
 */
export type Verdict = string | string[] | Array<[string, string]>;
export const VerdictSchema: z.ZodType<Verdict> = z.union([
  z.string().min(1).max(40),
  z.array(z.string().min(1).max(40)).max(12),
  z.array(z.tuple([z.string().min(1).max(80), z.string().min(1).max(80)])).max(6),
]);
export const SINGLE_VERDICTS = ['accept', 'reject', 'skip'] as const;
export const PAIR_VERDICTS = ['a', 'b', 'skip'] as const;

/** A verdict that is one of several, rather than a single string. */
export function isMultiVerdict(v: Verdict): v is string[] | Array<[string, string]> {
  return Array.isArray(v);
}

/** `[left, right]` pairs, as a match verdict always is. */
export function isPairVerdict(v: Verdict): v is Array<[string, string]> {
  return Array.isArray(v) && v.every((e) => Array.isArray(e));
}

export const RESULT_FORMATS = ['json', 'labels', 'preferences', 'summary'] as const;
export type ResultFormat = (typeof RESULT_FORMATS)[number];

/** Why `next` returned done. */
export type DoneReason = 'seen_all' | 'min_reviews' | 'deadline' | 'closed';

// ---------------------------------------------------------------------------
// Queue configuration (design §8.8 — the nine fields)
// ---------------------------------------------------------------------------

/**
 * One answer a `choose` / `select` reviewer can give: the thirteenth config
 * field (plan-modes §2.1). `id` is what lands in the verdict and in every
 * result format; `label` is what the chip says; `hint` sits under it.
 *
 * `skip` is reserved — it means "couldn't decide" in every mode and must never
 * be shadowed by an answer.
 */
export const OptionSchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, 'an option id is lowercase letters, digits, - and _ (max 40)')
      .refine((id) => id !== 'skip', { message: '"skip" is reserved and cannot be an option id' }),
    label: z.string().trim().min(1).max(80),
    hint: z.string().trim().max(200).optional(),
  })
  .strict();
export type Option = z.infer<typeof OptionSchema>;

/** Duplicate ids would make a verdict ambiguous; the message names the id. */
export function assertUniqueOptionIds(options: readonly Option[], where = 'options'): void {
  const seen = new Set<string>();
  for (const option of options) {
    if (seen.has(option.id)) throw new ValidationError(`${where}: duplicate option id "${option.id}"`);
    seen.add(option.id);
  }
}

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
    /** The sign-off: markdown shown on the Done screen once a reviewer has finished ("Expect results by tomorrow."). */
    outro: z.string().optional(),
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
    /**
     * `choose` / `select`: what the reviewer may answer. Required for those two
     * modes (unless every card brings its own list) and rejected for the rest.
     */
    options: z.array(OptionSchema).min(2).max(12).optional(),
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
  /** The sign-off shown on the Done screen (config `outro`). */
  outro: string | null;
  mode: Mode;
  feedback: Feedback;
  identity: Identity;
  order: Order;
  completion: Completion;
  /** choose / select: the queue's answer list; null in the other modes and when every card carries its own. */
  options: Option[] | null;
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
  /** choose / select: this card's own answer list, overriding the queue's. */
  options: Option[] | null;
  meta: Record<string, unknown>;
}

export interface Item {
  id: string;
  card_id: string;
  position: number;
  kind: ItemKind;
  ref: string;
  /** match: which column the item is in. Left items are placed, right items are the targets. */
  side: Side | null;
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
    /** match only: which column this item is in. Rejected in every other mode. */
    side: z.enum(SIDES).optional(),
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
    /** choose / select only: this card's answer list, overriding the queue's. */
    options: z.array(OptionSchema).min(2).max(12).optional(),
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
  side: Side | null;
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
  options: Option[] | null;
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
    outro: z.string().nullable().optional(),
    prompt: z.string().trim().min(1).nullable().optional(),
    feedback: z.enum(FEEDBACKS).optional(),
    identity: z.enum(IDENTITIES).optional(),
    target: z.number().int().positive().nullable().optional(),
    completion: CompletionSchema.optional(),
    /** Renames the link (same rules as `share --slug`); the old path stops resolving. */
    slug: z.string().trim().min(1).optional(),
    mode: z.enum(MODES).optional(),
    order: z.enum(ORDERS).optional(),
    /**
     * choose / select: the answer list. Once the queue has cards a label or a
     * hint may change and options may be appended, but removing one or
     * changing an id is 409 — it would reinterpret verdicts already stored
     * (plan-modes §2.1).
     */
    options: z.array(OptionSchema).min(2).max(12).optional(),
  })
  .strict();
export type QueuePatch = z.infer<typeof QueuePatchSchema>;

/** What the store changes on a PATCH — the settings, never the link or the status. */
export type QueueUpdate = Partial<
  Pick<
    Queue,
    'title' | 'intro' | 'outro' | 'prompt' | 'feedback' | 'identity' | 'target' | 'completion' | 'mode' | 'order' | 'options'
  >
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
  /** match: 'left' (to be placed) or 'right' (a target); null in every other mode. */
  side: Side | null;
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
  /** choose / select: already resolved — this card's list, else the queue's. null elsewhere. */
  options: Option[] | null;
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
  /** the owner's sign-off for the Done screen, or null */
  outro: string | null;
  mode: Mode;
  feedback: Feedback;
  identity: Identity;
  status: QueueStatus;
  total: number;
  /** the queue's default question, shown on the landing page ("You'll be asked: …") */
  prompt: string | null;
  /** soft per-reviewer goal, or null */
  target: number | null;
  /** choose / select: the queue's answer list, so the intro can name what the reviewer will pick from */
  options: Option[] | null;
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

/**
 * `upcoming` is present only when the request asked `?ahead=1`: the card that
 * would be served after `card` once `card` is judged, or null when there is
 * none. It is a hint for the browser's prefetch (plan-queue-ui §6.1), never a
 * promise -- `next` stays the truth.
 */
export type NextResponse =
  | { done: false; card: ReviewerCard; progress: ReviewerProgress; upcoming?: ReviewerCard | null }
  | { done: true; reason: DoneReason; progress: ReviewerProgress };

export const JudgeRequestSchema = z
  .object({
    card_id: z.string().min(1),
    verdict: VerdictSchema,
    note: z.string().max(10_000).optional(),
    ms: z.number().int().nonnegative().optional(),
  })
  .strict();
export type JudgeRequest = z.infer<typeof JudgeRequestSchema>;

export interface JudgeResponse {
  judgment_id: string;
  progress: ReviewerProgress;
  /** only with `?ahead=1`: what `next?ahead=1` would answer now, in the same round trip */
  next?: NextResponse;
}

/** POST /api/r/:token/undo */
export interface UndoResponse {
  /** false when the card's judgment is not this reviewer's newest in the queue (or there is none) */
  ok: boolean;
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
  /**
   * choose / select: judgments naming each option id.
   * match: judgments naming each `"<left>><right>"` pair.
   * `{}` for single and pair, whose tallies are the five fields above.
   */
  counts: Record<string, number>;
  /** non-skip judgments */
  n: number;
  /**
   * single / pair: the winning verdict. choose: the winning option id.
   * select: the ids a majority chose (possibly `[]`). match: the pairs a
   * majority agreed on (possibly `[]`). `'contested'` where a single winner
   * was expected and there was a tie; null when nobody has voted.
   */
  consensus: Verdict | 'contested' | null;
  /** share of non-skip judgments agreeing with consensus; 0 when n = 0 */
  agreement: number;
  contested: boolean;
}

export interface ResultsItem {
  id: string;
  kind: ItemKind;
  ref: string;
  /** match: 'left' or 'right'; null in every other mode */
  side: Side | null;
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
  /** choose / select: this card's own list, or null when it used the queue's */
  options: Option[] | null;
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
    /** choose / select: the queue's answer list; null elsewhere */
    options: Option[] | null;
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
    /**
     * choose / select: cards whose consensus named each option id — the
     * distribution the owner actually asked for. `{}` in the other modes.
     */
    counts: Record<string, number>;
    contested: number;
    notes: number;
  };
}

/**
 * One line of labels.jsonl. Field order is part of the format — these files
 * get read by eye as often as by jq — and which fields are present follows the
 * queue's mode (plan-modes §2.5):
 *
 *   single, pair   {ref, label, verdict, accept, reject, skip, n, contested, notes}
 *   choose         {ref, label, verdict, counts, n, contested, notes}   verdict: an option id
 *   select         the same, verdict: option ids
 *   match          the same, verdict: [left, right] pairs
 *
 * `label` is on every line whatever the mode: a consumer of propose-then-verify
 * ("was the model's pick right?") reads the proposal and the answer from one
 * file instead of joining back through results.json.
 */
export interface LabelLine {
  ref: string;
  /** the card's shown label, null when it had none */
  label: string | null;
  /** the consensus, or `'contested'` / `'unjudged'` when there is none to act on */
  verdict: Verdict | 'contested' | 'unjudged';
  /** single and pair only */
  accept?: number;
  reject?: number;
  skip?: number;
  /** choose, select and match only: per option id, or per `"<left>><right>"` pair */
  counts?: Record<string, number>;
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
