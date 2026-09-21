/**
 * The wizard is the front door for a person who has not read anything, so the
 * questions themselves are the product: this pins the exact wording and the
 * exact request bodies each set of answers produces. `WizardIO` is scripted,
 * so a test answers the way a person would — including by pressing Enter.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { describeScan, runWizard, type WizardIO } from '../../src/cli/wizard.js';
import type { FolderScan } from '../../src/infra/materialize.js';

const PAIRS = path.join(fileURLToPath(new URL('../..', import.meta.url)), 'test/fixtures/from/pairs.json');

/** Answers are consumed in order; Enter is ''. */
function scripted(answers: string[], records: unknown[] = [], scan: FolderScan = { counts: {}, total: 0, sidecar: false }) {
  const asked: string[] = [];
  const said: string[] = [];
  let next = 0;
  const io: WizardIO = {
    async ask(question) {
      asked.push(question);
      const answer = answers[next++];
      if (answer === undefined) throw new Error(`no scripted answer for: ${question}`);
      return answer;
    },
    say(line) {
      said.push(line);
    },
    async readRecords() {
      return records;
    },
    async scanFolder() {
      return scan;
    },
  };
  return { io, asked, said };
}

/** Every question up to and including "where is the data", for a title that suggests `link`. */
const common = (link: string) => [
  'Title for this queue:',
  `Name for the link [${link}]:`,
  'What does the reviewer do? [yes-no/a-or-b/pick-one/pick-any/match]',
  'The question to ask on every card (Enter for none):',
  'What counts as a yes? One or two sentences the reviewer will read (Enter to skip, or a path to a .md file):',
  'Ask reviewers why? [never/optional/on-reject/always]',
  'Ask reviewers for a name and email? [Y/n]',
  'Keep cards in file order? [y/N]',
  'How many people should see each card before it counts as done? [no minimum]',
  'Thank each reviewer after how many cards? [no target]',
  'Where is the data? [folder/manifest/file/skip]',
];

describe('runWizard', () => {
  const hereAsked = (link: string) => common(link).slice(0, -1);
  const CLIPS: FolderScan = { counts: { video: 6 }, total: 6, sidecar: true };

  it('offers the folder it was started in, and Enter takes it', async () => {
    const { io, asked, said } = scripted(
      ['Jarvis emotion clips', '', '', 'Does this match your expectations?', '', 'on-reject', '', '', '', '', '', ''],
      [],
      CLIPS,
    );

    const result = await runWizard(io);

    expect(said).toEqual(['This folder has 6 videos and an items.jsonl.']);
    expect(asked).toEqual([
      ...hereAsked('jarvis-emotion-clips'),
      'Use them? [Y/n]',
      'Open the review page when done? [Y/n]',
    ]);
    expect(result.add).toEqual({ paths: ['.'] });
    expect(result.config.prompt).toBe('Does this match your expectations?');
    // Enter on the link name sends no slug: the server derives it and can suffix a taken one.
    expect(result.config).not.toHaveProperty('slug');
  });

  it('sends a typed link name, or "random" for a token', async () => {
    const named = scripted(['Jarvis emotion clips', 'Jarvis Visualizer', '', '', '', '', '', '', '', '', '', '']);
    expect((await runWizard(named.io)).config.slug).toBe('Jarvis Visualizer');

    const random = scripted(['Jarvis emotion clips', 'random', '', '', '', '', '', '', '', '', '', '']);
    expect((await runWizard(random.io)).config.slug).toBe('random');
  });

  it('suggests "queue" when the title is too short to name a link', async () => {
    const { io, asked } = scripted(['Q1', '', '', '', '', '', '', '', '', '', '', '']);
    await runWizard(io);
    expect(asked[1]).toBe('Name for the link [queue]:');
  });

  it('falls back to asking where the data is when the folder is declined', async () => {
    const { io, asked } = scripted(
      ['T', '', '', '', '', '', '', '', '', '', 'n', 'manifest', './lines.jsonl', ''],
      [],
      { counts: { file: 2 }, total: 2, sidecar: false },
    );

    const result = await runWizard(io);

    expect(asked).toEqual([
      ...hereAsked('queue'),
      'Use them? [Y/n]',
      'Where is the data? [folder/manifest/file/skip]',
      'Path to the JSONL:',
      'Open the review page when done? [Y/n]',
    ]);
    expect(result.add).toEqual({ manifest: './lines.jsonl' });
  });

  it('says nothing about an empty folder and asks where the data is', async () => {
    const { io, asked, said } = scripted(['T', '', '', '', '', '', '', '', '', '', '', '']);
    const result = await runWizard(io);
    expect(said).toEqual([]);
    expect(asked).toEqual([...common('queue'), 'Open the review page when done? [Y/n]']);
    expect(result.add).toBeNull();
  });

  it('takes Enter for every default and a folder of files', async () => {
    const { io, asked } = scripted([
      'Batch 07 sprites', // title
      '', // link name: the suggestion
      '', // one thing at a time
      '', // no question
      '', // no intro
      '', // notes optional
      '', // name + email
      '', // not file order
      '', // no minimum
      '', // no target
      'folder',
      './out/batch-07',
      '', // open the page
    ]);

    const result = await runWizard(io);

    expect(asked).toEqual([...common('batch-07-sprites'), 'Path:', 'Open the review page when done? [Y/n]']);
    expect(result.config).toEqual({
      title: 'Batch 07 sprites',
      mode: 'single',
      feedback: 'optional',
      identity: 'name_email',
      order: 'coverage',
    });
    expect(result.add).toEqual({ paths: ['./out/batch-07'] });
    expect(result.openAfter).toBe(true);
  });

  it('maps a records file, and shows what it found in it', async () => {
    const records = JSON.parse(await readFile(PAIRS, 'utf8')) as unknown[];
    const { io, asked, said } = scripted(
      [
        'Ellis dialogue candidates',
        '', // link name
        'yes-no',
        'Is this really Ellis speaking?',
        '', // no intro
        'on-reject',
        'n', // anonymous
        'y', // file order
        '2', // two reviews per card
        '50', // thank them after 50
        'file',
        'test/fixtures/from/pairs.json',
        'line', // the text
        'id', // the ref
        'all', // keep every field as meta
        'confidence', // sort by the tool's own score
        '3', // cap
        'y', // open the page
      ],
      records,
    );

    const result = await runWizard(io);

    expect(said[0]).toBe(
      'Found 6 records. Fields in the first one: id, line, context, confidence, needs_review, chain_id, interlocutor',
    );
    expect(asked).toEqual([
      ...common('ellis-dialogue-candidates'),
      'Path to the JSON, JSONL or CSV:',
      'Which field is the text to judge? [line]',
      'Which field is the id? [id]',
      'Keep which fields as metadata? [all]',
      'Sort by a field? [none]',
      'Cap at how many cards? [all]',
      'Open the review page when done? [Y/n]',
    ]);
    expect(result.config).toEqual({
      title: 'Ellis dialogue candidates',
      mode: 'single',
      feedback: 'on_reject',
      identity: 'anonymous',
      order: 'fixed',
      prompt: 'Is this really Ellis speaking?',
      completion: { min_reviews_per_card: 2 },
      target: 50,
    });
    expect(result.add).toEqual({
      from: 'test/fixtures/from/pairs.json',
      map: { text: '.line', ref: '.id', meta: ['*'] },
      sort: [{ by: 'meta.confidence', order: 'asc' }],
      limit: 3,
    });
    expect(result.openAfter).toBe(true);
  });

  it('asks for both sides in two-up mode', async () => {
    const records = JSON.parse(await readFile(PAIRS, 'utf8')) as unknown[];
    const { io, asked } = scripted(
      [
        'A or B',
        '', // link name
        'a-or-b',
        'Which reply is better?',
        '',
        '',
        '',
        '',
        '',
        '',
        'file',
        'test/fixtures/from/pairs.json',
        'line', // side A
        'context', // side B
        'id',
        'confidence,needs_review', // a named list, not everything
        'needs_review desc',
        '', // no cap
        'n', // do not open the page
      ],
      records,
    );

    const result = await runWizard(io);

    expect(asked).toContain('Field for A:');
    expect(asked).toContain('Field for B:');
    expect(result.config.mode).toBe('pair');
    expect(result.add).toEqual({
      from: 'test/fixtures/from/pairs.json',
      map: {
        items: [{ text: '.line' }, { text: '.context' }],
        ref: '.id',
        meta: ['.confidence', '.needs_review'],
      },
      sort: [{ by: 'meta.needs_review', order: 'desc' }],
    });
    expect(result.openAfter).toBe(false);
  });

  it('re-asks for a title rather than making one up', async () => {
    const { io, asked, said } = scripted([
      '', // Enter on a required question
      '   ', // whitespace is not a title either
      'Finally a title',
      '', // link name
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      'skip',
      '',
    ]);

    const result = await runWizard(io);

    expect(asked.slice(0, 3)).toEqual([
      'Title for this queue:',
      'Title for this queue:',
      'Title for this queue:',
    ]);
    expect(said).toContain('  this one is needed');
    expect(result.config.title).toBe('Finally a title');
    expect(result.add).toBeNull();
  });
});

describe('describeScan', () => {
  it('reads like a sentence', () => {
    expect(describeScan({ counts: { image: 1 }, total: 1, sidecar: false })).toBe('This folder has 1 image.');
    expect(describeScan({ counts: { video: 6 }, total: 6, sidecar: true })).toBe(
      'This folder has 6 videos and an items.jsonl.',
    );
    expect(describeScan({ counts: { image: 3, text: 1 }, total: 4, sidecar: false })).toBe(
      'This folder has 3 images and 1 text file.',
    );
    expect(describeScan({ counts: { image: 40, audio: 2, file: 1 }, total: 43, sidecar: false })).toBe(
      'This folder has 40 images, 2 audio clips and 1 other file.',
    );
  });
});
