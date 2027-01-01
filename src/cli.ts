#!/usr/bin/env node
// Must come first: installs the node:sqlite ExperimentalWarning filter before
// any module that loads node:sqlite.
import './infra/quiet-warnings.js';

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { defineCommand, runMain } from 'citty';
import { connect, OwnerClient, type ClientOptions } from './client.js';
import {
  buildFieldMap,
  parseCount,
  parseInlineOptions,
  parseMode,
  parseOptionsJson,
  parseSortSpec,
} from './cli/args.js';
import { parseManifest } from './core/ingest/manifest.js';
import {
  MODES,
  RESULT_FORMATS,
  type AddCardsRequest,
  type QueueConfigInput,
  type QueueStatusResponse,
  type ResultFormat,
} from './core/model.js';
import { spawnDaemon } from './infra/daemon.js';
import { ensureHome, resolveHome } from './infra/home.js';
import { version } from './infra/version.js';

// ---------------------------------------------------------------------------
// Shared plumbing
// ---------------------------------------------------------------------------

/** Every command that talks to a server takes these (one config value that matters). */
const serverArgs = {
  url: {
    type: 'string',
    description: 'Server base URL (default $TRAINYTHING_URL, config.json, or http://127.0.0.1:4747)',
  },
  home: { type: 'string', description: 'TrainyThing home directory (default $TRAINYTHING_HOME)' },
} as const;

interface ServerArgs {
  url?: string | undefined;
  home?: string | undefined;
}

function clientOptions(args: ServerArgs): ClientOptions {
  const opts: ClientOptions = {};
  if (args.url) opts.baseUrl = args.url;
  if (args.home) opts.home = args.home;
  return opts;
}

function out(line: string): void {
  process.stdout.write(`${line}\n`);
}

function warn(line: string): void {
  process.stderr.write(`${line}\n`);
}

/** Errors are one line on stderr and exit 1 (never a stack trace at a human). */
async function guard(run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    warn(`error: ${message}`);
    process.exit(1);
  }
}

/** citty enforces required positionals; this narrows the type and guards the rest. */
function required(value: string | undefined, name: string): string {
  if (value === undefined || value === '') throw new Error(`missing ${name}`);
  return value;
}

function homeDirFrom(args: ServerArgs): string {
  return args.home ? path.resolve(args.home) : resolveHome();
}

function parsePort(value: string): number {
  const port = Number.parseInt(value, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`invalid --port: ${value}`);
  }
  return port;
}

/** `30s`, `10m`, `2h`, `1d`, or a bare number of seconds. */
export function parseDuration(value: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/i.exec(value.trim());
  if (!match) throw new Error(`invalid duration: ${value} (try 30s, 10m, 2h)`);
  const amount = Number.parseFloat(match[1] ?? '0');
  const unit = (match[2] ?? 's').toLowerCase();
  const scale: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
  return Math.round(amount * (scale[unit] ?? 1000));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function statusLine(s: QueueStatusResponse): string {
  return [
    `${s.cards} cards`,
    `${s.judged} judged`,
    `${s.reviewers} reviewers`,
    `coverage ${s.coverage.toFixed(2)}`,
    `${s.contested} contested`,
    s.done ? `done: yes (${s.reason ?? 'closed'})` : 'done: no',
  ].join(' · ');
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

// ---------------------------------------------------------------------------
// serve
// ---------------------------------------------------------------------------

const serve = defineCommand({
  meta: { name: 'serve', description: 'Run the TrainyThing server' },
  args: {
    port: { type: 'string', description: 'Port to listen on', default: '4747' },
    bind: { type: 'string', description: 'Address to bind', default: '127.0.0.1' },
    daemon: { type: 'boolean', description: 'Run detached in the background', default: false },
    home: serverArgs.home,
  },
  async run({ args }) {
    await guard(async () => {
      const port = parsePort(args.port);
      if (!args.daemon) {
        const { startServer } = await import('./server/main.js');
        const opts: { port: number; bind: string; home?: string } = { port, bind: args.bind };
        if (args.home) opts.home = path.resolve(args.home);
        await startServer(opts);
        return;
      }

      const home = ensureHome(homeDirFrom(args));
      const { pid } = await spawnDaemon({ port, bind: args.bind, home: home.dir });
      const url = `http://${args.bind}:${port}`;
      const client = new OwnerClient(url, home.config.owner_token);
      const deadline = Date.now() + 15_000;
      for (;;) {
        try {
          await client.health(AbortSignal.timeout(1_000));
          out(`trainything serving on ${url} (pid ${pid}, home: ${home.dir})`);
          return;
        } catch {
          if (Date.now() >= deadline) {
            throw new Error(`daemon started (pid ${pid}) but never answered ${url}/health; see ${home.logFile}`);
          }
          await sleep(250);
        }
      }
    });
  },
});

// ---------------------------------------------------------------------------
// create
// ---------------------------------------------------------------------------

const create = defineCommand({
  meta: { name: 'create', description: 'Create a review queue (no --title in a terminal: guided setup)' },
  args: {
    ...serverArgs,
    title: { type: 'string', description: 'Queue title (shown to reviewers)' },
    prompt: { type: 'string', description: 'The question asked on every card ("Is this really Holmes speaking?")' },
    intro: { type: 'string', description: 'Markdown intro: a file path or the text itself' },
    outro: { type: 'string', description: 'Markdown sign-off for the Done screen: a file path or the text itself' },
    mode: { type: 'string', description: `${MODES.join(' | ')}` },
    options: {
      type: 'string',
      description:
        'choose/select: the answers, as "happy:Happy,angry:Angry" or a path to a JSON array of {id,label,hint?}',
    },
    feedback: { type: 'string', description: 'off | optional | on_reject | required' },
    identity: { type: 'string', description: 'name_email | anonymous' },
    order: { type: 'string', description: 'coverage | fixed' },
    'min-reviews': { type: 'string', description: 'Reviews required per card before the queue is done' },
    target: { type: 'string', description: 'Soft per-reviewer goal: thank the reviewer after this many cards' },
    slug: {
      type: 'string',
      description: 'Link name, used in the URL and as the queue handle (default: from the title; "random" for a token)',
    },
    deadline: { type: 'string', description: 'ISO datetime after which the queue is done' },
    public: { type: 'boolean', description: 'Start a tunnel and return a public link', default: false },
    project: { type: 'string', description: 'Project tag (default: the current directory name)' },
    wizard: { type: 'boolean', description: 'Ask the questions instead of taking flags', default: false },
    json: { type: 'boolean', description: 'Print the raw JSON response', default: false },
  },
  async run({ args }) {
    // No title and a human at the keyboard: ask rather than fail. `--wizard`
    // forces it, which is how a piped script (or a test) drives the dialogue.
    if (args.wizard || (!args.title && process.stdin.isTTY === true)) {
      await createInteractively(args);
      return;
    }

    await guard(async () => {
      const title = required(args.title, '--title');
      const client = await connect(clientOptions(args));

      // --intro takes a file when the value names one, else the literal text.
      let intro: string | undefined;
      if (args.intro) {
        intro = existsSync(args.intro) ? readFileSync(args.intro, 'utf8') : args.intro;
      }

      // --outro follows the same rule: the sign-off the reviewer reads when done.
      let outro: string | undefined;
      if (args.outro) {
        outro = existsSync(args.outro) ? readFileSync(args.outro, 'utf8') : args.outro;
      }

      // `--options` takes a file when the value names one, else the inline list.
      const options =
        args.options === undefined || args.options === ''
          ? undefined
          : existsSync(args.options)
            ? parseOptionsJson(readFileSync(args.options, 'utf8'), args.options)
            : parseInlineOptions(args.options);

      const completion: { min_reviews_per_card?: number; deadline?: string } = {};
      const minReviews = args['min-reviews'];
      if (minReviews) completion.min_reviews_per_card = parseCount(minReviews, '--min-reviews');
      if (args.deadline) completion.deadline = args.deadline;

      const res = await client.createQueue({
        title,
        ...(intro !== undefined ? { intro } : {}),
        ...(outro !== undefined ? { outro } : {}),
        ...(args.prompt ? { prompt: args.prompt } : {}),
        ...(args.target ? { target: parseCount(args.target, '--target') } : {}),
        ...(args.slug ? { slug: args.slug } : {}),
        ...(args.mode ? { mode: parseMode(args.mode) } : {}),
        ...(options !== undefined ? { options } : {}),
        ...(args.feedback ? { feedback: args.feedback as 'off' | 'optional' | 'on_reject' | 'required' } : {}),
        ...(args.identity ? { identity: args.identity as 'name_email' | 'anonymous' } : {}),
        ...(args.order ? { order: args.order as 'coverage' | 'fixed' } : {}),
        ...(Object.keys(completion).length > 0 ? { completion } : {}),
        ...(args.public ? { public: true } : {}),
        project: args.project ? args.project : path.basename(process.cwd()),
      });

      if (args.json) {
        out(JSON.stringify(res, null, 2));
        return;
      }
      // The slug is the queue's name from here on; the id is plumbing (--json has it).
      out(res.queue.share_token ?? res.queue_id);
      if (res.queue.prompt !== null) out(`prompt: ${res.queue.prompt}`);
      if (res.queue.options !== null) {
        out(`options: ${res.queue.options.map((o) => `${o.id} (${o.label})`).join(', ')}`);
      }
      // `on_reject` has nothing to hang on where there is no reject, so say it
      // once, here, rather than letting the owner wonder why nobody was asked.
      if (res.queue.feedback === 'on_reject' && res.queue.mode !== 'single') {
        warn(`note: feedback on_reject behaves as optional in ${res.queue.mode} mode — there is no reject to ask about`);
      }
      out(`local: ${res.local_url}`);
      if (res.share_url !== null) out(`share: ${res.share_url}`);
    });
  },
});

/**
 * The guided path: the wizard collects the answers, then this does exactly
 * what the flags would have done — create, add, print the link.
 */
async function createInteractively(args: ServerArgs & { project?: string | undefined; public?: boolean }): Promise<void> {
  // Lazy, like the MCP server: readline is only paid for by the people who ask.
  const { runWizard, terminalIO, WizardAbort } = await import('./cli/wizard.js');
  const { io, close } = terminalIO();

  let result: Awaited<ReturnType<typeof runWizard>>;
  try {
    result = await runWizard(io);
  } catch (err) {
    close();
    if (err instanceof WizardAbort) {
      // Ctrl-C or end of input: no queue, no stack trace, no noise.
      process.stdout.write('\n');
      process.exit(130);
    }
    warn(`error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  close();

  await guard(async () => {
    const client = await connect(clientOptions(args));
    const config: QueueConfigInput = {
      ...result.config,
      project: args.project ? args.project : path.basename(process.cwd()),
      ...(args.public ? { public: true } : {}),
    };
    const res = await client.createQueue(config);

    if (result.add !== null) {
      const added = await client.addCards(res.queue_id, { ...result.add, cwd: process.cwd() });
      for (const w of added.warnings) warn(`warning: ${w}`);
      out(`added ${added.added} · total ${added.total}`);
    }

    const name = res.queue.share_token ?? res.queue_id;
    out(name);
    out(`local: ${res.local_url}`);
    if (res.share_url !== null) out(`share: ${res.share_url}`);
    if (result.openAfter) openInBrowser(res.local_url);
    else out(`open: trainything open ${name}`);
  });
}

// ---------------------------------------------------------------------------
// add
// ---------------------------------------------------------------------------

const add = defineCommand({
  meta: { name: 'add', description: 'Add cards from paths, a manifest, a records file, or stdin' },
  args: {
    ...serverArgs,
    queue: { type: 'positional', description: 'Queue id or link name' },
    paths: { type: 'positional', required: false, description: 'Files, folders or globs to add' },
    manifest: { type: 'string', description: 'Path to a JSONL manifest' },
    stdin: { type: 'boolean', description: 'Read a JSONL manifest from stdin', default: false },
    from: { type: 'string', description: 'A JSON array, JSONL or CSV file of records to map into cards' },
    select: { type: 'string', description: 'from: dot-path to the array inside a JSON object (data.pairs)' },
    // Field map. A SPEC is `.dot.path` into the record, or a `{a.b}` template.
    text: { type: 'string', description: 'SPEC for the card text (.line, or "{context}\\n\\n>> {line}")' },
    src: { type: 'string', description: 'SPEC for the card media path or URL' },
    ref: { type: 'string', description: 'SPEC for the card ref (default .id / .ref, else the record index)' },
    prompt: { type: 'string', description: 'SPEC for a per-card question (overrides the queue prompt)' },
    label: { type: 'string', description: 'SPEC for a heading the reviewer sees above each card (.emotion)' },
    kind: { type: 'string', description: 'image | text | audio | video | file' },
    meta: { type: 'string', description: 'Fields to keep as metadata: a,b,c or * for the whole record' },
    a: { type: 'string', description: 'pair mode: SPEC for side A\'s text' },
    b: { type: 'string', description: 'pair mode: SPEC for side B\'s text' },
    'a-src': { type: 'string', description: 'pair mode: SPEC for side A\'s media' },
    'b-src': { type: 'string', description: 'pair mode: SPEC for side B\'s media' },
    // Which of the records are worth a human. Every source honours these.
    sort: { type: 'string', description: 'path[:asc|desc], comma separated (meta.confidence:asc,ref:desc)' },
    limit: { type: 'string', description: 'Keep only the first N cards (after --sort)' },
    sample: { type: 'string', description: 'Keep a uniform random N cards instead of the first N' },
  },
  async run({ args }) {
    await guard(async () => {
      const queueId = required(args.queue, 'queue id');
      const positionals = (args._ as string[] | undefined) ?? [];
      const paths = positionals.slice(1);
      const client = await connect(clientOptions(args));
      const cwd = process.cwd();

      const sources = [paths.length > 0, Boolean(args.manifest), args.stdin, Boolean(args.from)].filter(Boolean).length;
      if (sources !== 1) {
        throw new Error('give exactly one of: paths, --manifest FILE, --from FILE, --stdin');
      }

      // sort / limit / sample apply to every source; the map only to --from.
      const req: AddCardsRequest = { cwd };
      if (args.sort) req.sort = parseSortSpec(args.sort);
      if (args.limit) req.limit = parseCount(args.limit, '--limit');
      if (args.sample) req.sample = parseCount(args.sample, '--sample');

      const map = buildFieldMap({
        text: args.text,
        src: args.src,
        ref: args.ref,
        prompt: args.prompt,
        label: args.label,
        kind: args.kind,
        meta: args.meta,
        a: args.a,
        b: args.b,
        aSrc: args['a-src'],
        bSrc: args['b-src'],
      });
      if (map !== undefined) req.map = map;
      if (args.select) req.select = args.select;

      if (args.stdin) req.cards = parseManifest(await readStdin(), { filename: 'stdin' });
      else if (args.manifest) req.manifest = args.manifest;
      else if (args.from) req.from = args.from;
      else req.paths = paths;

      const res = await client.addCards(queueId, req);
      for (const w of res.warnings) warn(`warning: ${w}`);
      out(`added ${res.added} · total ${res.total}`);
    });
  },
});

// ---------------------------------------------------------------------------
// share / status / wait
// ---------------------------------------------------------------------------

const share = defineCommand({
  meta: { name: 'share', description: 'Start a tunnel and print the public review link' },
  args: {
    ...serverArgs,
    queue: { type: 'positional', description: 'Queue id or link name' },
    slug: { type: 'string', description: 'Rename the link (the old one stops working); "random" for a token' },
  },
  async run({ args }) {
    await guard(async () => {
      const queueId = required(args.queue, 'queue id');
      const client = await connect(clientOptions(args));
      const res = await client.share(queueId, args.slug || undefined);
      if (res.changed) warn('warning: the public link changed; the previous one no longer works');
      out(res.share_url);
    });
  },
});

const status = defineCommand({
  meta: { name: 'status', description: 'Show queue progress' },
  args: {
    ...serverArgs,
    queue: { type: 'positional', description: 'Queue id or link name' },
    watch: { type: 'boolean', description: 'Poll every 2 s until the queue is done', default: false },
  },
  async run({ args }) {
    await guard(async () => {
      const queueId = required(args.queue, 'queue id');
      const client = await connect(clientOptions(args));

      if (args.watch) {
        for (;;) {
          const s = await client.status(queueId);
          out(statusLine(s));
          if (s.done) return;
          await sleep(2_000);
        }
      }

      const s = await client.status(queueId);
      out(statusLine(s));
      out(`status: ${s.status}`);
      out(`local: ${s.local_url}`);
      if (s.share_url !== null) out(`share: ${s.share_url}`);
    });
  },
});

const wait = defineCommand({
  meta: { name: 'wait', description: 'Block until the queue is done (exit 3 on timeout)' },
  args: {
    ...serverArgs,
    queue: { type: 'positional', description: 'Queue id or link name' },
    timeout: { type: 'string', description: 'Give up after this long (30s, 10m, 2h)', default: '2h' },
  },
  async run({ args }) {
    await guard(async () => {
      const queueId = required(args.queue, 'queue id');
      const client = await connect(clientOptions(args));
      const budget = parseDuration(args.timeout);
      const deadline = Date.now() + budget;

      // 1 s → 2 → 4 → 8 → 15 s: responsive at first, cheap over hours.
      let delay = 1_000;
      for (;;) {
        const s = await client.status(queueId);
        if (s.done) {
          out(statusLine(s));
          return;
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          warn(`timed out after ${args.timeout}: ${statusLine(s)}`);
          process.exit(3);
        }
        await sleep(Math.min(delay, remaining));
        delay = Math.min(delay * 2, 15_000);
      }
    });
  },
});

// ---------------------------------------------------------------------------
// results / close / reopen / list / open / dashboard
// ---------------------------------------------------------------------------

const results = defineCommand({
  meta: { name: 'results', description: 'Print or write the results document' },
  args: {
    ...serverArgs,
    queue: { type: 'positional', description: 'Queue id or link name' },
    format: { type: 'string', description: `One of ${RESULT_FORMATS.join(', ')}`, default: 'json' },
    out: { type: 'string', description: 'Write to this file (blobs are copied alongside)' },
    'include-contested': { type: 'boolean', description: 'preferences: keep contested pairs', default: false },
  },
  async run({ args }) {
    await guard(async () => {
      if (!(RESULT_FORMATS as readonly string[]).includes(args.format)) {
        throw new Error(`unknown --format: ${args.format} (want one of ${RESULT_FORMATS.join(', ')})`);
      }
      const queueId = required(args.queue, 'queue id');
      const client = await connect(clientOptions(args));
      const opts: { format: ResultFormat; out?: string; includeContested?: boolean } = {
        format: args.format as ResultFormat,
      };
      if (args.out) opts.out = path.resolve(process.cwd(), args.out);
      if (args['include-contested']) opts.includeContested = true;

      const res = await client.results(queueId, opts);
      if ('path' in res) out(res.path);
      else process.stdout.write(res.body);
    });
  },
});

const close = defineCommand({
  meta: { name: 'close', description: 'Close a queue' },
  args: { ...serverArgs, queue: { type: 'positional', description: 'Queue id or link name' } },
  async run({ args }) {
    await guard(async () => {
      const queueId = required(args.queue, 'queue id');
      const client = await connect(clientOptions(args));
      const res = await client.close(queueId);
      out(`closed at ${res.closed_at}`);
    });
  },
});

const list = defineCommand({
  meta: { name: 'list', description: 'List queues in this project' },
  args: {
    ...serverArgs,
    project: { type: 'string', description: 'Filter by project (default: the current directory name)' },
    all: { type: 'boolean', description: 'List every project', default: false },
  },
  async run({ args }) {
    await guard(async () => {
      const client = await connect(clientOptions(args));
      const project = args.all ? undefined : args.project ? args.project : path.basename(process.cwd());
      const queues = await client.listQueues(project);
      if (queues.length === 0) {
        warn(project === undefined ? 'no queues' : `no queues in project ${project}`);
        return;
      }

      const rows = queues.map((q) => [
        q.slug ?? q.queue_id,
        q.progress.done ? 'done' : q.status,
        `${q.progress.judged}/${q.progress.cards}`,
        String(q.progress.reviewers),
        q.title,
      ]);
      const widths = [0, 1, 2, 3].map((i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
      for (const row of rows) {
        const cells = row.map((cell, i) => (i < widths.length ? cell.padEnd(widths[i] ?? 0) : cell));
        out(cells.join('  ').trimEnd());
      }
    });
  },
});

/** Best effort: the URL is printed either way, so a missing opener is not an error. */
function openInBrowser(url: string): void {
  const cmd =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  try {
    const child = spawn(cmd, [url], { detached: true, stdio: 'ignore', shell: process.platform === 'win32' });
    child.on('error', () => {});
    child.unref();
  } catch {
    /* printing the URL is the fallback */
  }
}

/** The dashboard is the daemon's root. */
async function openDashboard(args: ServerArgs): Promise<void> {
  const client = await connect(clientOptions(args));
  const url = `${client.baseUrl}/`;
  out(url);
  openInBrowser(url);
}

const dashboard = defineCommand({
  meta: { name: 'dashboard', description: 'Open the owner dashboard in a browser' },
  args: { ...serverArgs },
  async run({ args }) {
    await guard(() => openDashboard(args));
  },
});

const open = defineCommand({
  meta: { name: 'open', description: 'Open a queue in a browser (no queue: the dashboard)' },
  args: {
    ...serverArgs,
    queue: { type: 'positional', required: false, description: 'Queue id or link name' },
  },
  async run({ args }) {
    await guard(async () => {
      // No queue named: there is nothing to guess at, and the dashboard is the
      // page that lists them all.
      if (!args.queue) {
        await openDashboard(args);
        return;
      }
      const client = await connect(clientOptions(args));
      const { local_url } = await client.getQueue(args.queue);
      out(local_url);
      openInBrowser(local_url);
    });
  },
});

const reopen = defineCommand({
  meta: { name: 'reopen', description: 'Reopen a closed queue so reviewers are served cards again' },
  args: { ...serverArgs, queue: { type: 'positional', description: 'Queue id or link name' } },
  async run({ args }) {
    await guard(async () => {
      const queueId = required(args.queue, 'queue id');
      const client = await connect(clientOptions(args));
      const { queue } = await client.reopen(queueId);
      out(`reopened ${queue.share_token ?? queue.id}`);
    });
  },
});

// ---------------------------------------------------------------------------
// mcp
// ---------------------------------------------------------------------------

const mcp = defineCommand({
  meta: { name: 'mcp', description: 'Run the stdio MCP server' },
  async run() {
    await guard(async () => {
      // Lazy: the MCP SDK is only paid for when an agent actually asks for it.
      const { runMcpServer } = await import('./mcp/server.js');
      await runMcpServer();
    });
  },
});

// ---------------------------------------------------------------------------

const main = defineCommand({
  meta: {
    name: 'trainything',
    version,
    description: 'Queue up generated artifacts, review them fast, hand the verdicts back to the agent.',
  },
  subCommands: { serve, create, add, share, status, wait, results, close, reopen, list, open, dashboard, mcp },
});

// `npx trainything` with nothing after it, typed by a person: open the
// dashboard. A script or an agent (no terminal) still gets the usage text.
if (process.argv.length === 2 && process.stdout.isTTY && process.stdin.isTTY) {
  process.argv.push('dashboard');
}

void runMain(main);
