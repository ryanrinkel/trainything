/**
 * The stdio MCP server (design §8.1, §8.4; plan P3).
 *
 * A thin client over `client.ts`, exactly like the CLI — the HTTP seam is the
 * only thing either of them knows about. Three rules shape this file:
 *
 * 1. **stdout is the protocol channel.** Nothing but the transport may write
 *    to it. Diagnostics go to stderr.
 * 2. **`connect()` happens inside handlers, never at startup.** The MCP
 *    process must come up on a machine with no daemon and no home directory;
 *    the first tool call is what pays for auto-start (design §8.2).
 * 3. **No handler throws and no handler blocks on a human** (design §8.4).
 *    Errors come back as `isError` text an agent can read and act on.
 */
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { connect, type OwnerClient } from '../client.js';
import {
  CardInputSchema,
  CompletionSchema,
  FEEDBACKS,
  FieldMapSchema,
  SortSpecSchema,
  IDENTITIES,
  MODES,
  OptionSchema,
  ORDERS,
  RESULT_FORMATS,
  type AddCardsRequest,
  type QueueConfigInput,
} from '../core/model.js';
import { version } from '../infra/version.js';
import { GUIDE, INSTRUCTIONS } from './guide.js';

/**
 * Longer than the CLI's default because an agent's first call may be the one
 * that cold-starts the daemon, and a timeout here reads to the agent as "the
 * tool is broken" (design §8.2).
 */
const CONNECT_TIMEOUT_MS = 20_000;

/** The `project` tag every queue gets when the caller does not name one. */
function defaultProject(): string {
  return path.basename(process.cwd());
}

function ok(payload: unknown): CallToolResult {
  const text = JSON.stringify(payload, null, 2);
  const result: CallToolResult = { content: [{ type: 'text', text }] };
  // `structuredContent` must be an object; array- and string-shaped payloads
  // travel as text only.
  if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) {
    result.structuredContent = payload as Record<string, unknown>;
  }
  return result;
}

/** The document formats are already text; do not wrap them in JSON. */
function okText(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] };
}

function fail(err: unknown): CallToolResult {
  const message = err instanceof Error ? err.message : String(err);
  return { isError: true, content: [{ type: 'text', text: message }] };
}

/** Every handler is wrapped: a thrown error is an agent-readable message. */
async function run(fn: (client: OwnerClient) => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    const client = await connect({ timeoutMs: CONNECT_TIMEOUT_MS });
    return await fn(client);
  } catch (err) {
    return fail(err);
  }
}

// ---------------------------------------------------------------------------
// Tool descriptions. An agent reads these as much as it reads the guide, so
// each one says what the tool does, what comes back, and what to do next.
// ---------------------------------------------------------------------------

const CREATE_QUEUE_DESCRIPTION =
  'Create a review queue: the set of things you want a human to judge, plus how they should judge them. ' +
  'Set `prompt` to the question every card should ask ("Is this really Holmes speaking?", "Which reply is ' +
  'better?") — a reviewer who knows the question judges faster and more consistently than one guessing at it. ' +
  'Give it a title the reviewer will see and an `intro` in markdown saying what counts as good — the intro is ' +
  'where the reviewer learns the standard, so write it even though it is optional. Defaults are single mode, ' +
  'optional notes, name+email identity, coverage order and no completion threshold; set `feedback: "on_reject"` ' +
  'when you need to know why something is bad, `completion.min_reviews_per_card: 2` when disagreement matters, ' +
  '`order: "fixed"` when sequence matters and `identity: "anonymous"` when you do not need names. ' +
  'CHOOSE THE MODE FROM THE SHAPE OF THE DATA YOU WANT BACK: "single" for a yes/no filter, "pair" for A/B ' +
  'preference pairs, "choose" (plus `options`) for a class label — the mode that trains a classifier — ' +
  '"select" (plus `options`) for tags where several can be true at once, and "match" to align a card\'s ' +
  'left-hand items with its right-hand ones. A closed set of answers is always better than asking for a note ' +
  'and normalising it afterwards. `target: 50` thanks each reviewer after that many cards (a soft goal; it never makes the ' +
  'queue done) — set it when the queue is long enough that a volunteer needs a finish line. `public: true` starts ' +
  'the tunnel now instead of making you call share_queue. Returns {queue_id, local_url, share_url, queue} — `queue` echoes ' +
  'the settings you asked for and the ones you inherited. The queue is empty until you call add_cards.';

const ADD_CARDS_DESCRIPTION =
  'Add cards to a queue. One card is one thing a human judges with one gesture. Pass EXACTLY ONE source: ' +
  '`from` for a file of records — any JSON array (or an object plus `select: "data.pairs"`), JSONL, or CSV, ' +
  'which is what an extractor, an eval run or a notebook already emits, so no jq step is needed; `paths` for a ' +
  'folder, glob or list of files (absolute, or relative to the working directory you launched this server from; ' +
  'a sidecar items.jsonl next to the files is honoured as their manifest); `manifest` for the path to a JSONL ' +
  'file with one card per line (short form {"ref","kind","src"|"text","prompt"?}, long form {"ref","items":[…]}); ' +
  'or `cards` for inline card objects when you already hold the text. ' +
  'With `from` and no `map` the default rules apply: `id` or `ref` becomes the card ref (else the record\'s ' +
  '1-based index), `text` / `line` / `content` becomes the body, a `messages` array is rendered as chat turns, ' +
  'and every other field rides along in meta. Give `map` when those guess wrong: each value is a SPEC — starting ' +
  'with "." it is a dot-path into the record (".line", ".meta.chain_id", ".turns[0].text"), anything else is a ' +
  'template whose {a.b} placeholders are filled in ("{context}\\n\\n>> {line}"). `map.meta` is a list of dot-paths ' +
  '(["*"] keeps the whole record) and `map.items` is two specs for pair mode. ' +
  '`sort` (dot-paths into the produced card: "meta.confidence", "ref"), `limit` and `sample` work with EVERY ' +
  'source and are applied before anything is copied — ask how much of the data actually needs a human, sort by ' +
  'the tool\'s own confidence and cap: 200 well-chosen cards get reviewed, 4,000 do not. ' +
  'In match mode a card comes from `manifest` or `cards`, never from `from`: each item needs side: "left" or ' +
  '"right" (1-6 per side), which a flat record cannot express. In choose and select, `map.label` is how you put ' +
  'a proposed answer on the card for a human to confirm. ' +
  'Set each `ref` to something you can map back to the source: ref is what every result format echoes back. ' +
  'Files are copied into TrainyThing\'s own store, so the originals can move afterwards. Returns ' +
  '{added, total, warnings} — read the warnings: they name oversized items, records a map skipped, and sidecar ' +
  'lines that matched no file. Can be called more than once on an open queue.';

const SHARE_QUEUE_DESCRIPTION =
  'Open a public tunnel to the queue and return the link to hand to reviewers. Surface `share_url` to the user ' +
  'verbatim and tell them how to review (accept/reject with the buttons or the arrow keys, and that they will be ' +
  'asked why on rejects if you set feedback to on_reject). Calling it again on an already-shared queue returns ' +
  'the live link. If `changed` comes back true the previous link is dead — usually because the daemon restarted — ' +
  'so tell the user the link changed and give them the new one. Does not wait for anyone: reviewing happens on ' +
  'human time, and polling get_status or asking the user is how you find out it finished.';

const GET_STATUS_DESCRIPTION =
  'How far along the review is: {cards, judged, judgments, reviewers, coverage, min_per_card, done, reason, ' +
  'contested, share_url, local_url}. Returns immediately — it never waits for a human. Poll it with backoff ' +
  '(30s, then 60s, then 120s) or, better, ask the user to tell you when they are done and stop polling. `done` ' +
  'is true once the completion policy is met (min_reviews_per_card on every card, a passed deadline, or the ' +
  'queue closed); with no policy set, `judged` versus `cards` is what tells you whether it is worth reading ' +
  'the results yet.';

const GET_RESULTS_DESCRIPTION =
  'Read the verdicts. Use `format: "summary"` first — markdown written for you to read, with the counts, then ' +
  'the notes grouped by verdict and tagged with each card ref. `format: "labels"` is JSONL, one line per card, ' +
  'for pruning a dataset. `format: "preferences"` is JSONL chosen/rejected pairs (pair mode only; contested ' +
  'pairs are excluded unless include_contested is true). `format: "json"` is the canonical document with every ' +
  'individual judgment and is LARGE, so pass `out: "results.json"` to write it to a file and read the file ' +
  'instead of flooding your context. Consensus is the majority of non-skip verdicts and a tie is contested; ' +
  'contested cards are yours to report to the user, not to resolve. Works on an open queue too.';

const CLOSE_QUEUE_DESCRIPTION =
  'Close the queue: reviewers who open the link from now on are told it is finished, and the queue counts as ' +
  'done regardless of coverage. Returns {closed_at}. Results stay readable after closing, so this is the right ' +
  'thing to call once you have what you need — but do not close a queue whose link you just handed out.';

const LIST_QUEUES_DESCRIPTION =
  'List queues as [{queue_id, title, project, status, progress}]. By default it shows only this project (the ' +
  'basename of the working directory this server was launched from), which is almost always what you want; pass ' +
  '`all: true` to see every queue on the machine, or `project` to name a different one. Use it to recover a ' +
  'queue_id you have lost, or to check whether a review you started earlier has been finished.';

// ---------------------------------------------------------------------------

export async function runMcpServer(opts?: { transport?: Transport }): Promise<void> {
  const server = new McpServer({ name: 'trainything', version }, { instructions: INSTRUCTIONS });

  // -- create_queue ---------------------------------------------------------
  server.registerTool(
    'create_queue',
    {
      title: 'Create a review queue',
      description: CREATE_QUEUE_DESCRIPTION,
      inputSchema: {
        title: z.string().min(1).describe('Shown to the reviewer at the top of the queue.'),
        prompt: z
          .string()
          .min(1)
          .optional()
          .describe(
            'The question asked on every card ("Is this really Holmes speaking?", "Which reply is better?"). ' +
              'A card can override it; without one the reviewer only has the intro to go on.',
          ),
        target: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Soft per-reviewer goal: thank the reviewer after this many cards. Never makes the queue done.'),
        intro: z
          .string()
          .optional()
          .describe('Markdown shown once before reviewing: what the reviewer is looking at and what counts as good.'),
        mode: z
          .enum(MODES)
          .optional()
          .describe(
            'What the reviewer does. single (default): yes or no about one thing. pair: pick A or B. ' +
              'choose: pick one of `options`. select: pick any of `options`, or none. ' +
              'match: pair the card\'s left-hand items with its right-hand ones.',
          ),
        options: z
          .array(z.object(OptionSchema.shape))
          .min(2)
          .max(12)
          .optional()
          .describe(
            'choose and select only, and required for them: what the reviewer may answer, as ' +
              '[{id, label, hint?}]. `id` is what lands in every result format — keep it short and stable ' +
              '("happy", "off_model") — and `label` is the word on the chip. Rejected in the other modes. ' +
              'Once the queue has cards you may reword a label or append an option, but never remove or ' +
              'rename an id: judgments already refer to it.',
          ),
        feedback: z
          .enum(FEEDBACKS)
          .optional()
          .describe('Note box: off, optional (default), on_reject (asks why on every reject), required.'),
        identity: z.enum(IDENTITIES).optional().describe('name_email (default) or anonymous.'),
        order: z
          .enum(ORDERS)
          .optional()
          .describe('coverage (default): least-judged first, so reviewers spread out. fixed: insertion order.'),
        completion: CompletionSchema.optional().describe(
          'When the queue counts as done: {min_reviews_per_card} and/or {deadline} as an ISO datetime.',
        ),
        public: z.boolean().optional().describe('true starts the tunnel now and returns share_url immediately.'),
        slug: z
          .string()
          .optional()
          .describe(
            'Link name: the path of the review link (/r/jarvis-visualizer) and the handle every tool accepts as ' +
              'queue_id. Default: derived from the title, suffixed if taken. Pass it when the user names one; ' +
              '"random" gives an unguessable token instead.',
          ),
        project: z
          .string()
          .optional()
          .describe('Grouping tag for list_queues. Defaults to the basename of the working directory.'),
      },
    },
    async (args) =>
      run(async (client) => {
        const input: QueueConfigInput = {
          title: args.title,
          project: args.project ?? defaultProject(),
        };
        if (args.prompt !== undefined) input.prompt = args.prompt;
        if (args.target !== undefined) input.target = args.target;
        if (args.slug !== undefined) input.slug = args.slug;
        if (args.intro !== undefined) input.intro = args.intro;
        if (args.mode !== undefined) input.mode = args.mode;
        if (args.feedback !== undefined) input.feedback = args.feedback;
        if (args.identity !== undefined) input.identity = args.identity;
        if (args.order !== undefined) input.order = args.order;
        if (args.completion !== undefined) input.completion = args.completion;
        if (args.options !== undefined) input.options = args.options;
        if (args.public !== undefined) input.public = args.public;

        const res = await client.createQueue(input);
        // Echo the settings back: the agent asked for some of them and
        // inherited the rest, and this is the cheapest way to be sure which.
        return ok({
          queue_id: res.queue_id,
          slug: res.queue.share_token,
          local_url: res.local_url,
          share_url: res.share_url,
          queue: {
            title: res.queue.title,
            prompt: res.queue.prompt,
            target: res.queue.target,
            mode: res.queue.mode,
            options: res.queue.options,
            feedback: res.queue.feedback,
            identity: res.queue.identity,
            order: res.queue.order,
            completion: res.queue.completion,
          },
          next: 'add cards with add_cards, then share_queue. Call the queue by its slug when talking to the user; every tool accepts it as queue_id.',
        });
      }),
  );

  // -- add_cards ------------------------------------------------------------
  server.registerTool(
    'add_cards',
    {
      title: 'Add cards to a queue',
      description: ADD_CARDS_DESCRIPTION,
      inputSchema: {
        queue_id: z.string().min(1).describe('From create_queue.'),
        from: z
          .string()
          .optional()
          .describe(
            'Path to a file of records: a JSON array, a JSON object plus `select`, JSONL, or CSV. ' +
              'One record becomes one card.',
          ),
        select: z.string().optional().describe('from: dot-path to the array inside a JSON object, e.g. "data.pairs".'),
        map: z
          .object(FieldMapSchema.shape)
          .optional()
          .describe(
            'from: which field is what. Each value is a SPEC — ".line" is a dot-path into the record, ' +
              '"{context}\\n\\n>> {line}" is a template. Omit it to use the default rules ' +
              '(id/ref -> ref, text/line/content or chat messages -> body, the rest -> meta). ' +
              'meta is a list of dot-paths (["*"] for the whole record); items is two specs for pair mode.',
          ),
        sort: z
          .array(SortSpecSchema)
          .optional()
          .describe(
            'Order the cards before limit/sample: [{by: "meta.confidence", order: "asc"}]. ' +
              '`by` is a dot-path into the produced card (ref, prompt, text, meta.*). Works with every source.',
          ),
        limit: z.number().int().positive().optional().describe('Keep only the first N cards, after sort.'),
        sample: z.number().int().positive().optional().describe('Keep a uniform random N cards instead of the first N.'),
        paths: z
          .array(z.string())
          .optional()
          .describe('Files, folders or globs. Absolute, or relative to this server\'s working directory.'),
        manifest: z.string().optional().describe('Path to a JSONL manifest, one card per line.'),
        cards: z
          .array(CardInputSchema)
          .optional()
          .describe(
            'Inline cards: short form or {ref, items: [...]}. A choose/select card may carry its own ' +
              '`options` to override the queue\'s; a match card\'s items each carry side: "left" | "right".',
          ),
      },
    },
    async (args) =>
      run(async (client) => {
        const sources = [
          args.paths !== undefined && args.paths.length > 0,
          args.manifest !== undefined && args.manifest !== '',
          args.cards !== undefined && args.cards.length > 0,
          args.from !== undefined && args.from !== '',
        ].filter(Boolean).length;
        if (sources !== 1) {
          throw new Error('give exactly one non-empty source: from, paths, manifest, or cards');
        }

        // The server resolves relative paths against this, not against its own
        // cwd — the agent's directory is the one the user meant.
        const req: AddCardsRequest = { cwd: process.cwd() };
        if (args.paths !== undefined && args.paths.length > 0) req.paths = args.paths;
        if (args.manifest !== undefined && args.manifest !== '') req.manifest = args.manifest;
        if (args.cards !== undefined && args.cards.length > 0) req.cards = args.cards;
        if (args.from !== undefined && args.from !== '') req.from = args.from;
        if (args.select !== undefined && args.select !== '') req.select = args.select;
        if (args.map !== undefined) req.map = args.map;
        if (args.sort !== undefined && args.sort.length > 0) req.sort = args.sort;
        if (args.limit !== undefined) req.limit = args.limit;
        if (args.sample !== undefined) req.sample = args.sample;

        const res = await client.addCards(args.queue_id, req);
        return ok({ added: res.added, total: res.total, warnings: res.warnings });
      }),
  );

  // -- share_queue ----------------------------------------------------------
  server.registerTool(
    'share_queue',
    {
      title: 'Get the public review link',
      description: SHARE_QUEUE_DESCRIPTION,
      inputSchema: {
        queue_id: z.string().min(1).describe('From create_queue, or the queue slug.'),
        slug: z
          .string()
          .optional()
          .describe('Rename the link before sharing; the old path stops working. "random" for a token.'),
      },
    },
    async (args) =>
      run(async (client) => {
        const res = await client.share(args.queue_id, args.slug);
        return ok({
          share_url: res.share_url,
          changed: res.changed,
          ...(res.changed ? { note: 'the previous link no longer works' } : {}),
        });
      }),
  );

  // -- get_status -----------------------------------------------------------
  server.registerTool(
    'get_status',
    {
      title: 'Review progress',
      description: GET_STATUS_DESCRIPTION,
      inputSchema: { queue_id: z.string().min(1).describe('From create_queue.') },
    },
    async (args) => run(async (client) => ok(await client.status(args.queue_id))),
  );

  // -- get_results ----------------------------------------------------------
  server.registerTool(
    'get_results',
    {
      title: 'Read the verdicts',
      description: GET_RESULTS_DESCRIPTION,
      inputSchema: {
        queue_id: z.string().min(1).describe('From create_queue.'),
        format: z
          .enum(RESULT_FORMATS)
          .optional()
          .describe('summary (read this first), labels (prune), preferences (pair mode), json (canonical, large).'),
        out: z
          .string()
          .optional()
          .describe('Write the document to this path instead of returning it. Relative paths resolve against cwd.'),
        include_contested: z.boolean().optional().describe('preferences only: keep contested pairs, flagged.'),
      },
    },
    async (args) =>
      run(async (client) => {
        const options: { format?: (typeof RESULT_FORMATS)[number]; out?: string; includeContested?: boolean } = {};
        if (args.format !== undefined) options.format = args.format;
        if (args.out !== undefined && args.out !== '') options.out = path.resolve(process.cwd(), args.out);
        if (args.include_contested !== undefined) options.includeContested = args.include_contested;

        const res = await client.results(args.queue_id, options);
        if ('path' in res) return ok({ path: res.path, bytes: res.bytes, format: res.format });
        return okText(res.body);
      }),
  );

  // -- close_queue ----------------------------------------------------------
  server.registerTool(
    'close_queue',
    {
      title: 'Close a queue',
      description: CLOSE_QUEUE_DESCRIPTION,
      inputSchema: { queue_id: z.string().min(1).describe('From create_queue.') },
    },
    async (args) => run(async (client) => ok(await client.close(args.queue_id))),
  );

  // -- list_queues ----------------------------------------------------------
  server.registerTool(
    'list_queues',
    {
      title: 'List queues',
      description: LIST_QUEUES_DESCRIPTION,
      inputSchema: {
        project: z.string().optional().describe('Filter by project tag. Defaults to this working directory\'s name.'),
        all: z.boolean().optional().describe('true lists every queue on this machine, ignoring project.'),
      },
    },
    async (args) =>
      run(async (client) => {
        const project = args.all === true ? undefined : (args.project ?? defaultProject());
        const queues = await client.listQueues(project);
        return ok(
          queues.map((q) => ({
            queue_id: q.queue_id,
            title: q.title,
            project: q.project,
            status: q.status,
            progress: q.progress,
          })),
        );
      }),
  );

  // -- the guide ------------------------------------------------------------
  server.registerResource(
    'guide',
    'trainything://guide',
    {
      title: 'TrainyThing guide',
      description: 'How to run a review queue end to end',
      mimeType: 'text/markdown',
    },
    async () => ({
      contents: [{ uri: 'trainything://guide', mimeType: 'text/markdown', text: GUIDE }],
    }),
  );

  const transport = opts?.transport ?? new StdioServerTransport();
  const closed = new Promise<void>((resolve) => {
    server.server.onclose = () => resolve();
  });
  await server.connect(transport);
  await closed;
}
