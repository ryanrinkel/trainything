/**
 * The human front door: `trainything create` with nothing to go on (design §5
 * — a person who has never read the docs should be able to start a review).
 *
 * The wizard is a *pure* dialogue: it asks questions through a `WizardIO` and
 * returns the same two request bodies the flags would have built, so the
 * caller (cli.ts) does the talking to the server and the tests can script the
 * answers. Nothing here prints a URL, creates a queue, or exits.
 *
 * Every question fits on one line, names its default in brackets, and takes
 * Enter for that default. The order is the order a person thinks in: what is
 * this, what am I asking, what counts as a yes, who answers, then the data.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { OptionSchema } from '../core/model.js';
import type {
  AddCardsRequest,
  FieldMap,
  ItemKind,
  ItemMap,
  Mode,
  Option,
  QueueConfigInput,
  SortSpec,
} from '../core/model.js';
import type { FolderScan } from '../infra/materialize.js';
import { slugify } from '../core/slug.js';

// ---------------------------------------------------------------------------
// The seam
// ---------------------------------------------------------------------------

export interface WizardIO {
  /** Ask one question and return the trimmed answer ('' when the user just pressed Enter). */
  ask(question: string, opts?: { default?: string; choices?: string[] }): Promise<string>;
  say(line: string): void;
  /** Read a .json / .jsonl / .csv file into records (the real one is `parseRecords`). */
  readRecords(file: string): Promise<unknown[]>;
  /** What `add` would pick up from a folder, so the wizard can offer the one it was started in. */
  scanFolder(dir: string): Promise<FolderScan>;
}

export interface WizardResult {
  config: QueueConfigInput;
  /** null when the user chose `skip`: create the queue empty and add cards later. */
  add: AddCardsRequest | null;
  openAfter: boolean;
}

/** Ctrl-C or end of input: the caller exits 130 without a stack trace. */
export class WizardAbort extends Error {
  constructor() {
    super('cancelled');
    this.name = 'WizardAbort';
  }
}

// ---------------------------------------------------------------------------
// Question strings — the whole product surface of this file
// ---------------------------------------------------------------------------

const Q_TITLE = 'Title for this queue:';
/** Enter takes the suggestion — but by *omitting* `slug`, so the server can suffix it if the name is taken. */
const qSlug = (suggested: string): string => `Name for the link [${suggested}]:`;
/**
 * The first real question, and the one everything else follows from: the
 * gesture *is* the shape of the data (plan-modes §1.1). The choices are named
 * for what the reviewer does, not for the mode's internal name.
 */
const Q_MODE = 'What does the reviewer do? [yes-no/a-or-b/pick-one/pick-any/match]';
const MODE_BY_ANSWER: Record<string, Mode> = {
  'yes-no': 'single',
  'a-or-b': 'pair',
  'pick-one': 'choose',
  'pick-any': 'select',
  match: 'match',
};
const qOption = (n: number): string => `Answer ${n}:`;
const Q_PROMPT = 'The question to ask on every card (Enter for none):';
const Q_INTRO =
  'What counts as a yes? One or two sentences the reviewer will read (Enter to skip, or a path to a .md file):';
const Q_FEEDBACK = 'Ask reviewers why? [never/optional/on-reject/always]';
const Q_IDENTITY = 'Ask reviewers for a name and email? [Y/n]';
const Q_ORDER = 'Keep cards in file order? [y/N]';
const Q_MIN_REVIEWS = 'How many people should see each card before it counts as done? [no minimum]';
const Q_TARGET = 'Thank each reviewer after how many cards? [no target]';
const Q_HERE = 'Use them? [Y/n]';
const Q_SOURCE = 'Where is the data? [folder/manifest/file/skip]';
const Q_FOLDER = 'Path:';
const Q_MANIFEST = 'Path to the JSONL:';
const Q_FILE = 'Path to the JSON, JSONL or CSV:';
const Q_ITEM_A = 'Field for A:';
const Q_ITEM_B = 'Field for B:';
const Q_META = 'Keep which fields as metadata? [all]';
const Q_SORT = 'Sort by a field? [none]';
const Q_LIMIT = 'Cap at how many cards? [all]';
const Q_OPEN = 'Open the review page when done? [Y/n]';
const MATCH_SOURCE_NOTE =
  'Match cards need a JSONL manifest: one card per line, with an items array whose entries carry ' +
  'side: "left" or side: "right" (1-6 each). Example line: ' +
  '{"ref":"c1","items":[{"text":"Second to the right...","side":"left"},{"text":"Peter","side":"right"}]}';

/** Fields the default map would read as the body / the ref, in the order it tries them. */
const TEXT_GUESSES = ['text', 'line', 'content', 'messages'] as const;
const REF_GUESSES = ['id', 'ref', 'index'] as const;
/** Sort keys that are card fields rather than metadata. */
const CARD_SORT_KEYS = ['ref', 'text', 'prompt'] as const;

/** How a scan reads back: "6 videos and an items.jsonl", "3 images, 1 text file". */
const KIND_NOUNS: Record<ItemKind, [one: string, many: string]> = {
  image: ['image', 'images'],
  video: ['video', 'videos'],
  audio: ['audio clip', 'audio clips'],
  text: ['text file', 'text files'],
  file: ['other file', 'other files'],
};
const KIND_ORDER: ItemKind[] = ['image', 'video', 'audio', 'text', 'file'];

export function describeScan(scan: FolderScan): string {
  const parts = KIND_ORDER.flatMap((kind) => {
    const n = scan.counts[kind] ?? 0;
    if (n === 0) return [];
    const [one, many] = KIND_NOUNS[kind];
    return [`${n} ${n === 1 ? one : many}`];
  });
  const list = parts.length <= 2 ? parts.join(' and ') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `This folder has ${list}${scan.sidecar ? ' and an items.jsonl' : ''}.`;
}

// ---------------------------------------------------------------------------
// Answer readers
// ---------------------------------------------------------------------------

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Re-asks until the answer is one of the choices; Enter takes `fallback`. */
async function askChoice<T extends string>(
  io: WizardIO,
  question: string,
  choices: readonly T[],
  fallback: T,
): Promise<T> {
  for (;;) {
    const answer = (await io.ask(question, { default: fallback, choices: [...choices] })).toLowerCase();
    if (answer === '') return fallback;
    const hit = choices.find((c) => c === answer);
    if (hit !== undefined) return hit;
    io.say(`  not one of ${choices.join(' / ')} — try again`);
  }
}

async function askYesNo(io: WizardIO, question: string, fallback: boolean): Promise<boolean> {
  for (;;) {
    const answer = (await io.ask(question, { default: fallback ? 'y' : 'n', choices: ['y', 'n'] })).toLowerCase();
    if (answer === '') return fallback;
    if (answer === 'y' || answer === 'yes') return true;
    if (answer === 'n' || answer === 'no') return false;
    io.say('  answer y or n');
  }
}

/** A positive whole number, or undefined for "no answer". */
async function askCount(io: WizardIO, question: string): Promise<number | undefined> {
  for (;;) {
    const answer = await io.ask(question);
    if (answer === '') return undefined;
    const n = Number.parseInt(answer, 10);
    if (Number.isInteger(n) && n > 0 && String(n) === answer) return n;
    io.say('  a whole number, or Enter to skip');
  }
}

async function askRequired(io: WizardIO, question: string): Promise<string> {
  for (;;) {
    const answer = await io.ask(question);
    if (answer !== '') return answer;
    io.say('  this one is needed');
  }
}

// ---------------------------------------------------------------------------
// The `file` branch
// ---------------------------------------------------------------------------

function firstRecordFields(records: unknown[]): string[] {
  const first = records[0];
  return isRecordObject(first) ? Object.keys(first) : [];
}

function guess(fields: string[], candidates: readonly string[]): string | undefined {
  return candidates.find((c) => fields.includes(c));
}

/** `[line]` when we can guess, `[none]` when the record shape is a surprise. */
function bracket(value: string | undefined): string {
  return `[${value ?? 'none'}]`;
}

/**
 * `confidence` -> `meta.confidence`, because that is where the field ends up
 * once the card is built; `ref` / `text` / `prompt` and anything already
 * qualified are taken as written.
 */
function sortKeyFor(field: string): string {
  if (field.includes('.') || field.startsWith('items[')) return field;
  if ((CARD_SORT_KEYS as readonly string[]).includes(field)) return field;
  return `meta.${field}`;
}

function parseSortAnswer(answer: string): SortSpec | undefined {
  const parts = answer.split(/\s+/).filter((p) => p !== '');
  const field = parts[0];
  if (field === undefined) return undefined;
  const order = (parts[1] ?? 'asc').toLowerCase() === 'desc' ? 'desc' : 'asc';
  return { by: sortKeyFor(field), order };
}

/**
 * The answer list for `pick-one` / `pick-any`, one per line as `id: Label`.
 * A bare word is both id and label, which is what most people type.
 */
async function askOptions(io: WizardIO): Promise<Option[]> {
  io.say('The answers the reviewer picks from, one per line as `id: Label` (or just a word). Enter on its own when done.');
  const options: Option[] = [];
  while (options.length < 12) {
    const answer = await io.ask(qOption(options.length + 1));
    if (answer === '') {
      if (options.length >= 2) break;
      io.say('  at least two answers');
      continue;
    }
    const colon = answer.indexOf(':');
    const id = (colon === -1 ? answer : answer.slice(0, colon))
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    const label = colon === -1 ? answer.trim() : answer.slice(colon + 1).trim();
    const parsed = OptionSchema.safeParse({ id, label });
    if (!parsed.success) {
      io.say(`  ${parsed.error.issues[0]?.message ?? 'not a valid answer'} — try "happy: Happy"`);
      continue;
    }
    if (options.some((option) => option.id === parsed.data.id)) {
      io.say(`  "${parsed.data.id}" is already on the list`);
      continue;
    }
    options.push(parsed.data);
  }
  return options;
}

async function askFileSource(io: WizardIO, mode: Mode): Promise<AddCardsRequest> {
  let file = '';
  let records: unknown[] = [];
  for (;;) {
    file = await askRequired(io, Q_FILE);
    try {
      records = await io.readRecords(file);
      break;
    } catch (err) {
      if (err instanceof WizardAbort) throw err;
      io.say(`  ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const fields = firstRecordFields(records);
  io.say(
    `Found ${records.length} records. Fields in the first one: ${fields.length === 0 ? '(none)' : fields.join(', ')}`,
  );

  const map: FieldMap = {};

  if (mode === 'pair') {
    const a = await askRequired(io, Q_ITEM_A);
    const b = await askRequired(io, Q_ITEM_B);
    const items: [ItemMap, ItemMap] = [{ text: `.${a}` }, { text: `.${b}` }];
    map.items = items;
  } else {
    const textGuess = guess(fields, TEXT_GUESSES);
    const text = (await io.ask(`Which field is the text to judge? ${bracket(textGuess)}`, {
      ...(textGuess !== undefined ? { default: textGuess } : {}),
    })) || (textGuess ?? '');
    // `messages` is the chat shape: the default rules render the turns far
    // better than a dot-path ever could, so leave the map alone.
    const chat = text === 'messages' && Array.isArray((records[0] as Record<string, unknown> | undefined)?.['messages']);
    if (text !== '' && !chat) map.text = `.${text}`;
  }

  const refGuess = guess(fields, REF_GUESSES);
  const ref = (await io.ask(`Which field is the id? ${bracket(refGuess)}`, {
    ...(refGuess !== undefined ? { default: refGuess } : {}),
  })) || (refGuess ?? '');
  if (ref !== '') map.ref = `.${ref}`;

  const metaAnswer = (await io.ask(Q_META, { default: 'all' })) || 'all';
  if (metaAnswer === 'all' || metaAnswer === '*') {
    map.meta = ['*'];
  } else {
    const specs = metaAnswer
      .split(',')
      .map((f) => f.trim())
      .filter((f) => f !== '')
      .map((f) => (f.startsWith('.') ? f : `.${f}`));
    if (specs.length > 0) map.meta = specs;
  }

  const sort = parseSortAnswer(await io.ask(Q_SORT, { default: 'none' }));
  // Sorting on a field nobody kept would silently do nothing; keep it.
  if (sort !== undefined && map.meta !== undefined && map.meta[0] !== '*' && sort.by.startsWith('meta.')) {
    const spec = `.${sort.by.slice('meta.'.length)}`;
    if (!map.meta.includes(spec)) map.meta = [...map.meta, spec];
  }

  const limit = await askCount(io, Q_LIMIT);

  const req: AddCardsRequest = { from: file };
  if (Object.keys(map).length > 0) req.map = map;
  if (sort !== undefined) req.sort = [sort];
  if (limit !== undefined) req.limit = limit;
  return req;
}

// ---------------------------------------------------------------------------
// The dialogue
// ---------------------------------------------------------------------------

export async function runWizard(rawIo: WizardIO): Promise<WizardResult> {
  // Trailing spaces are a typo, never an answer — and trimming here means a
  // scripted io behaves exactly like a person's terminal.
  const io: WizardIO = {
    ask: async (question, opts) => (await rawIo.ask(question, opts)).trim(),
    say: (line) => rawIo.say(line),
    readRecords: (file) => rawIo.readRecords(file),
    scanFolder: (dir) => rawIo.scanFolder(dir),
  };

  const title = await askRequired(io, Q_TITLE);
  const slug = await io.ask(qSlug(slugify(title)), { default: slugify(title) });
  const answer = await askChoice(
    io,
    Q_MODE,
    ['yes-no', 'a-or-b', 'pick-one', 'pick-any', 'match'] as const,
    'yes-no',
  );
  const mode: Mode = MODE_BY_ANSWER[answer] ?? 'single';
  const options = mode === 'choose' || mode === 'select' ? await askOptions(io) : null;
  const prompt = await io.ask(Q_PROMPT);

  const introAnswer = await io.ask(Q_INTRO);
  const intro =
    introAnswer !== '' && existsSync(introAnswer) ? readFileSync(introAnswer, 'utf8') : introAnswer;

  const why = await askChoice(io, Q_FEEDBACK, ['never', 'optional', 'on-reject', 'always'] as const, 'optional');
  const feedback = why === 'never' ? 'off' : why === 'on-reject' ? 'on_reject' : why === 'always' ? 'required' : 'optional';
  const identity = (await askYesNo(io, Q_IDENTITY, true)) ? 'name_email' : 'anonymous';
  const order = (await askYesNo(io, Q_ORDER, false)) ? 'fixed' : 'coverage';
  const minReviews = await askCount(io, Q_MIN_REVIEWS);
  const target = await askCount(io, Q_TARGET);

  const config: QueueConfigInput = { title, mode, feedback, identity, order };
  if (options !== null) config.options = options;
  if (slug !== '') config.slug = slug;
  if (prompt !== '') config.prompt = prompt;
  if (intro !== '') config.intro = intro;
  if (minReviews !== undefined) config.completion = { min_reviews_per_card: minReviews };
  if (target !== undefined) config.target = target;

  // `trainything create` is usually run from inside the data (design §5.1:
  // "the last batch is in ./out"), so offer that folder first and only fall
  // back to asking where the data is when it is somewhere else.
  let add: AddCardsRequest | null = null;
  // A match card cannot come from a folder or a flat record: only a manifest
  // can say which items are on which side, so the wizard says so and asks for
  // one rather than offering three sources that would all fail.
  if (mode === 'match') {
    io.say(MATCH_SOURCE_NOTE);
    const manifest = await io.ask(Q_MANIFEST);
    if (manifest !== '') add = { manifest };
  } else {
    const here = await io.scanFolder('.');
    if (here.total > 0) {
      io.say(describeScan(here));
      if (await askYesNo(io, Q_HERE, true)) add = { paths: ['.'] };
    }
    if (add === null) {
      const source = await askChoice(io, Q_SOURCE, ['folder', 'manifest', 'file', 'skip'] as const, 'skip');
      if (source === 'folder') add = { paths: [await askRequired(io, Q_FOLDER)] };
      else if (source === 'manifest') add = { manifest: await askRequired(io, Q_MANIFEST) };
      else if (source === 'file') add = await askFileSource(io, mode);
    }
  }

  const openAfter = await askYesNo(io, Q_OPEN, true);
  return { config, add, openAfter };
}

// ---------------------------------------------------------------------------
// The real terminal
// ---------------------------------------------------------------------------

/**
 * `WizardIO` over stdin/stdout. Ctrl-C and end of input both abort the pending
 * question with `WizardAbort` rather than leaving the process wedged on a
 * promise that will never settle.
 */
export function terminalIO(): { io: WizardIO; close: () => void } {
  // One shared line iterator, not `rl.question` per turn: readline's iterator
  // keeps its own queue, so a piped stdin (`printf … | trainything create
  // --wizard`) answers every question instead of losing the lines that
  // arrived while no question was pending.
  const rlPromise = import('node:readline/promises').then(({ createInterface }) => {
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: process.stdin.isTTY === true,
    });
    // Ctrl-C closes the interface, which ends the iterator: the pending
    // question rejects with WizardAbort instead of hanging.
    rl.on('SIGINT', () => rl.close());
    return { rl, lines: rl[Symbol.asyncIterator]() };
  });

  const io: WizardIO = {
    async ask(question) {
      const { lines } = await rlPromise;
      // Never gate on the stream having ended: a pipe closes long before its
      // lines have been read. The iterator drains its queue first and only
      // then reports done, which is the real end of the conversation.
      process.stdout.write(`${question} `);
      const next = await lines.next();
      if (next.done === true) throw new WizardAbort();
      const answer = String(next.value);
      // A pipe has no keyboard to echo the answer or the Enter that ended it;
      // writing both keeps a scripted run readable as a transcript.
      if (process.stdin.isTTY !== true) process.stdout.write(`${answer}\n`);
      return answer.trim();
    },
    say(line) {
      process.stdout.write(`${line}\n`);
    },
    async readRecords(file) {
      const { parseRecords } = await import('../infra/materialize.js');
      const { readFile } = await import('node:fs/promises');
      const abs = path.resolve(process.cwd(), file);
      return parseRecords(await readFile(abs, 'utf8'), abs);
    },
    async scanFolder(dir) {
      const { scanFolder } = await import('../infra/materialize.js');
      return scanFolder(path.resolve(process.cwd(), dir));
    },
  };

  return {
    io,
    close: () => {
      void rlPromise
        .then(({ rl }) => {
          rl.close();
          process.stdin.pause();
        })
        .catch(() => undefined);
    },
  };
}
