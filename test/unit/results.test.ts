import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildResults,
  labelsJsonl,
  renderResults,
  summaryMarkdown,
  toLabels,
  toPreferences,
} from '../../src/core/results/index.js';
import type { ResultsDocument } from '../../src/core/model.js';
import {
  chooseFixture,
  fixtureItemSrc,
  matchFixture,
  pairFixture,
  selectFixture,
  singleFixture,
} from '../helpers/fixture-queue.js';

const GOLDEN_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'golden');
const UPDATE = process.env['UPDATE_GOLDEN'] === '1';

/** Byte-for-byte against test/golden/<name>; UPDATE_GOLDEN=1 rewrites it. */
function expectGolden(name: string, actual: string): void {
  const path = join(GOLDEN_DIR, name);
  if (UPDATE) {
    mkdirSync(GOLDEN_DIR, { recursive: true });
    writeFileSync(path, actual);
    return;
  }
  expect(actual).toBe(readFileSync(path, 'utf8'));
}

function singleDoc(): ResultsDocument {
  const f = singleFixture();
  return buildResults({ ...f, itemSrc: fixtureItemSrc });
}

function pairDoc(): ResultsDocument {
  const f = pairFixture();
  return buildResults({ ...f, itemSrc: fixtureItemSrc });
}

function chooseDoc(): ResultsDocument {
  return buildResults({ ...chooseFixture(), itemSrc: fixtureItemSrc });
}

function selectDoc(): ResultsDocument {
  return buildResults({ ...selectFixture(), itemSrc: fixtureItemSrc });
}

function matchDoc(): ResultsDocument {
  return buildResults({ ...matchFixture(), itemSrc: fixtureItemSrc });
}

describe('golden files', () => {
  it('results.json', () => {
    expectGolden('results.json', renderResults(singleDoc(), 'json').body);
  });

  it('labels.jsonl', () => {
    expectGolden('labels.jsonl', renderResults(singleDoc(), 'labels').body);
  });

  it('summary.md', () => {
    expectGolden('summary.md', renderResults(singleDoc(), 'summary').body);
  });

  it('pair-results.json', () => {
    expectGolden('pair-results.json', renderResults(pairDoc(), 'json').body);
  });

  it('preferences.jsonl', () => {
    expectGolden('preferences.jsonl', renderResults(pairDoc(), 'preferences').body);
  });

  it('preferences-contested.jsonl', () => {
    expectGolden(
      'preferences-contested.jsonl',
      renderResults(pairDoc(), 'preferences', { includeContested: true }).body,
    );
  });

  // plan-modes §7: one golden per new mode, so a change to a verdict shape or
  // a distribution shows up as a diff rather than as a surprise downstream.
  it('choose-results.json', () => {
    expectGolden('choose-results.json', renderResults(chooseDoc(), 'json').body);
  });

  it('labels-choose.jsonl', () => {
    expectGolden('labels-choose.jsonl', renderResults(chooseDoc(), 'labels').body);
  });

  it('labels-select.jsonl', () => {
    expectGolden('labels-select.jsonl', renderResults(selectDoc(), 'labels').body);
  });

  it('labels-match.jsonl', () => {
    expectGolden('labels-match.jsonl', renderResults(matchDoc(), 'labels').body);
  });

  it('summary-choose.md', () => {
    expectGolden('summary-choose.md', renderResults(chooseDoc(), 'summary').body);
  });

  it('summary-match.md', () => {
    expectGolden('summary-match.md', renderResults(matchDoc(), 'summary').body);
  });
});

describe('buildResults', () => {
  const doc = singleDoc();

  it('copies the queue block', () => {
    expect(doc.trainything).toBe('1');
    expect(doc.queue).toEqual({
      id: 'q_batch07',
      slug: null,
      title: 'Batch 07 sprites',
      mode: 'single',
      intro: 'Sprites from batch 07. Reject anything off-model.',
      feedback: 'on_reject',
      identity: 'name_email',
      order: 'coverage',
      completion: { min_reviews_per_card: 2 },
      options: null,
      prompt: null,
      target: null,
      status: 'closed',
      created_at: '2026-09-09T09:00:00.000Z',
      closed_at: '2026-09-09T12:00:00.000Z',
      project: 'vn-sprites',
    });
  });

  it('counts consensus per option in choose, and per agreed tag in select', () => {
    expect(chooseDoc().summary.counts).toEqual({ happy: 1, smug: 1 });
    // b01 agreed on two tags, b03 on one; b02's consensus is empty.
    expect(selectDoc().summary.counts).toEqual({ taunt: 1, joke: 1, promise: 1 });
    expect(matchDoc().summary.counts).toEqual({});
  });

  it('carries the queue prompt and target, and echoes each card prompt as stored', () => {
    const f = pairFixture();
    const doc = buildResults({
      ...f,
      queue: { ...f.queue, prompt: 'Which is more on-model?', target: 20 },
      itemSrc: fixtureItemSrc,
    });
    expect(doc.queue.prompt).toBe('Which is more on-model?');
    expect(doc.queue.target).toBe(20);
    // p03 has no prompt of its own: the queue default applied when it was
    // reviewed, but results echo what was stored rather than resolving it.
    expect(doc.cards.find((c) => c.ref === 'p03')?.prompt).toBeNull();
    expect(doc.cards.find((c) => c.ref === 'p01')?.prompt).toBe('Which is more on-model?');
  });

  it('orders reviewers by first judgment, not by input order', () => {
    expect(doc.reviewers.map((r) => r.id)).toEqual(['rv_ryan', 'rv_ana', 'rv_bo']);
    expect(doc.reviewers.map((r) => r.judged)).toEqual([7, 6, 5]);
    expect(doc.reviewers[0]).toMatchObject({
      first_at: '2026-09-09T10:00:00.000Z',
      last_at: '2026-09-09T10:03:00.000Z',
    });
  });

  it('drops reviewers with no judgments in this queue', () => {
    const f = singleFixture();
    const extra = { ...f.reviewers[0]!, id: 'rv_ghost', name: 'Ghost', email_hash: 'hash_ghost' };
    const withGhost = buildResults({ ...f, reviewers: [...f.reviewers, extra], itemSrc: fixtureItemSrc });
    expect(withGhost.reviewers.map((r) => r.id)).not.toContain('rv_ghost');
    expect(withGhost.summary.reviewers).toBe(3);
  });

  it('keeps cards in position order with mapped item src', () => {
    expect(doc.cards.map((c) => c.ref)).toEqual(['s001', 's002', 's003', 's004', 's005', 's006', 's007', 's008']);
    expect(doc.cards[0]!.items[0]!.src).toBe(`blobs/${'01'.repeat(32)}.png`);
    expect(doc.cards[0]!.meta).toEqual({ pixel_art: true });
  });

  it('orders each card’s judgments by time and names the reviewer', () => {
    const s006 = doc.cards.find((c) => c.ref === 's006')!;
    expect(s006.judgments).toEqual([
      { reviewer: 'rv_ryan', verdict: 'accept', note: null, ms: 1400, at: '2026-09-09T10:02:30.000Z' },
      { reviewer: 'rv_ana', verdict: 'reject', note: 'reads as the narrator', ms: 1680, at: '2026-09-09T10:07:30.000Z' },
    ]);
    expect(s006.summary).toMatchObject({ consensus: 'contested', contested: true, agreement: 0.5, n: 2 });
  });

  it('summary counts cards, not judgments (except notes)', () => {
    expect(doc.summary).toEqual({
      cards: 8,
      judged: 7, // s008 was never served
      reviewers: 3,
      accept: 3, // s001 s002 s003
      reject: 2, // s004 s005
      skip: 1, // s007: judged, but only skips
      a: 0,
      b: 0,
      counts: {}, // the two-way modes tally into the five fields above
      contested: 1, // s006
      notes: 4, // judgments carrying a note
    });
    expect(doc.summary.accept + doc.summary.reject + doc.summary.contested + doc.summary.skip).toBe(doc.summary.judged);
  });

  it('is JSON-round-trippable with no undefined', () => {
    expect(JSON.parse(JSON.stringify(doc))).toEqual(doc);
  });

  it('is stable across builds', () => {
    expect(renderResults(singleDoc(), 'json').body).toBe(renderResults(singleDoc(), 'json').body);
  });
});

describe('labels', () => {
  const lines = toLabels(singleDoc());
  const byRef = new Map(lines.map((l) => [l.ref, l]));

  it('one line per card, in card order', () => {
    expect(lines.map((l) => l.ref)).toEqual(['s001', 's002', 's003', 's004', 's005', 's006', 's007', 's008']);
  });

  it('consensus verdicts', () => {
    expect(byRef.get('s001')).toEqual({
      ref: 's001',
      label: null,
      verdict: 'accept',
      accept: 3,
      reject: 0,
      skip: 0,
      n: 3,
      contested: false,
      notes: [],
    });
    expect(byRef.get('s004')!.verdict).toBe('reject');
    expect(byRef.get('s004')!.notes).toEqual(['hair went orange again']);
  });

  it('contested cards carry the flag and the notes', () => {
    expect(byRef.get('s006')).toEqual({
      ref: 's006',
      label: null,
      verdict: 'contested',
      accept: 1,
      reject: 1,
      skip: 0,
      n: 2,
      contested: true,
      notes: ['reads as the narrator'],
    });
  });

  it('skip-only and never-judged are both unjudged, told apart by skip/n', () => {
    expect(byRef.get('s007')).toMatchObject({ verdict: 'unjudged', skip: 1, n: 0, contested: false });
    expect(byRef.get('s008')).toMatchObject({ verdict: 'unjudged', skip: 0, n: 0, notes: [] });
  });

  it('field order is part of the format', () => {
    const first = labelsJsonl(singleDoc()).split('\n')[0]!;
    expect(Object.keys(JSON.parse(first))).toEqual([
      'ref',
      'label',
      'verdict',
      'accept',
      'reject',
      'skip',
      'n',
      'contested',
      'notes',
    ]);
  });

  // The counting modes swap the three yes/no tallies for `counts`, and every
  // line carries `label` whatever the mode (plan-modes §2.5).
  it('the counting modes carry counts instead of accept/reject/skip', () => {
    const first = labelsJsonl(chooseDoc()).split('\n')[0]!;
    expect(Object.keys(JSON.parse(first))).toEqual([
      'ref',
      'label',
      'verdict',
      'counts',
      'n',
      'contested',
      'notes',
    ]);
  });

  it('a select verdict is a set of ids and a match verdict is a list of pairs', () => {
    expect(toLabels(selectDoc()).map((l) => l.verdict)).toEqual([['taunt', 'joke'], [], ['promise']]);
    expect(toLabels(matchDoc())[0]?.verdict).toEqual([
      ['left-1', 'right-1'],
      ['left-2', 'right-2'],
    ]);
  });

  it('carries the card label, which is what propose-then-verify reads back', () => {
    const f = singleFixture();
    const labelled = buildResults({
      ...f,
      cards: f.cards.map((card) => (card.ref === 's001' ? { ...card, label: 'smug' } : card)),
      itemSrc: fixtureItemSrc,
    });
    expect(toLabels(labelled).find((l) => l.ref === 's001')?.label).toBe('smug');
  });

  it('ends with a trailing newline and no blank line', () => {
    const body = labelsJsonl(singleDoc());
    expect(body.endsWith('\n')).toBe(true);
    expect(body.trimEnd().split('\n')).toHaveLength(8);
  });

  it('pair-mode labels use a/b verdicts', () => {
    const pair = toLabels(pairDoc());
    expect(pair.map((l) => l.verdict)).toEqual(['a', 'b', 'contested']);
  });
});

describe('preferences', () => {
  it('is empty in single mode', () => {
    expect(toPreferences(singleDoc())).toEqual([]);
  });

  it('one line per decided pair, contested excluded', () => {
    const lines = toPreferences(pairDoc());
    expect(lines.map((l) => l.ref)).toEqual(['p01', 'p02']);
    expect(lines[0]).toEqual({
      ref: 'p01',
      prompt: 'Which is more on-model?',
      chosen: { ref: 'p01a.png', src: `blobs/${'11'.repeat(32)}.png`, text: null },
      rejected: { ref: 'p01b.png', src: `blobs/${'12'.repeat(32)}.png`, text: null },
      agreement: 0.667,
      n: 3,
    });
  });

  it('consensus b puts the second item in chosen', () => {
    const p02 = toPreferences(pairDoc()).find((l) => l.ref === 'p02')!;
    expect(p02.chosen.ref).toBe('p02b.png');
    expect(p02.rejected.ref).toBe('p02a.png');
    expect(p02.n).toBe(1);
    expect(p02.agreement).toBe(1);
    expect('contested' in p02).toBe(false);
  });

  it('--include-contested adds the tie with contested: true', () => {
    const lines = toPreferences(pairDoc(), { includeContested: true });
    expect(lines.map((l) => l.ref)).toEqual(['p01', 'p02', 'p03']);
    const p03 = lines[2]!;
    expect(p03.contested).toBe(true);
    expect(p03.agreement).toBe(0.5);
    // Text items carry their text and no src.
    expect(p03.chosen).toEqual({
      ref: 'p03a',
      src: null,
      text: 'Ellis leans on the railing and says nothing.',
    });
    expect(p03.prompt).toBeNull();
  });
});

describe('summary.md', () => {
  it('headline, sections and note grouping', () => {
    const md = summaryMarkdown(singleDoc());
    expect(md.startsWith('# Batch 07 sprites — results\n\n')).toBe(true);
    expect(md).toContain('8 cards · 3 reviewers · 3 accept (38%) · 2 reject · 1 contested');
    expect(md).toContain('1 card not yet judged.');
    expect(md).toContain('## Rejection notes (3)');
    expect(md).toContain('- hair went orange again (s004)');
    expect(md).toContain('## Contested cards (1)');
    expect(md).toContain('- s006 — 1 accept / 1 reject — "reads as the narrator"');
    expect(md).toContain('## Accept notes (1)');
    expect(md).toContain('- nice pose (s002)');
    expect(md.endsWith('\n')).toBe(true);
    expect(md.endsWith('\n\n')).toBe(false);
  });

  it('prints empty sections with (0) and no unjudged line when everything is judged', () => {
    const f = singleFixture();
    const doc = buildResults({
      ...f,
      cards: f.cards.slice(0, 3),
      judgments: f.judgments.filter((j) => j.card_id === 'c_s001' && j.reviewer_id === 'rv_ryan'),
      itemSrc: fixtureItemSrc,
    });
    const md = summaryMarkdown(doc);
    expect(md).toContain('3 cards · 1 reviewer · 1 accept (33%) · 0 reject · 0 contested');
    expect(md).toContain('2 cards not yet judged.');
    expect(md).toContain('## Rejection notes (0)\n');
    expect(md).toContain('## Contested cards (0)\n');
    expect(md).toContain('## Accept notes (0)\n');
    expect(md).not.toContain('Skip notes');
  });

  it('pluralises the reviewer count', () => {
    const f = singleFixture();
    const doc = buildResults({
      ...f,
      judgments: f.judgments.filter((j) => j.reviewer_id === 'rv_ryan'),
      itemSrc: fixtureItemSrc,
    });
    expect(summaryMarkdown(doc)).toContain('· 1 reviewer ·');
  });

  it('adds a Skip notes section only when a skip carries a note', () => {
    const f = singleFixture();
    const judgments = f.judgments.map((j) =>
      j.verdict === 'skip' ? { ...j, note: 'cannot tell\nat this size' } : j,
    );
    const md = summaryMarkdown(buildResults({ ...f, judgments, itemSrc: fixtureItemSrc }));
    expect(md).toContain('## Skip notes (1)');
    // Newlines are flattened so a note is always one bullet.
    expect(md).toContain('- cannot tell at this size (s007)');
  });

  it('pair mode swaps accept/reject for A/B', () => {
    const md = summaryMarkdown(pairDoc());
    expect(md).toContain('3 cards · 3 reviewers · 1 A (33%) · 1 B · 1 contested');
    expect(md).toContain('## Notes on B (1)');
    expect(md).toContain('- B reads as the narrator (p03)');
    expect(md).toContain('- p03 — 1 A / 1 B — "B reads as the narrator"');
    expect(md).toContain('## Notes on A (0)');
  });

  it('0% rather than NaN on an empty queue', () => {
    const f = singleFixture();
    const doc = buildResults({ ...f, cards: [], judgments: [], itemSrc: fixtureItemSrc });
    expect(summaryMarkdown(doc)).toContain('0 cards · 0 reviewers · 0 accept (0%) · 0 reject · 0 contested');
  });
});

describe('renderResults', () => {
  const doc = singleDoc();

  it('json is pretty-printed with a trailing newline', () => {
    const r = renderResults(doc, 'json');
    expect(r.contentType).toBe('application/json');
    expect(r.filename).toBe('results.json');
    expect(r.body).toBe(`${JSON.stringify(doc, null, 2)}\n`);
  });

  it('content types and filenames', () => {
    expect(renderResults(doc, 'labels')).toMatchObject({
      contentType: 'application/x-ndjson',
      filename: 'labels.jsonl',
    });
    expect(renderResults(doc, 'preferences')).toMatchObject({
      contentType: 'application/x-ndjson',
      filename: 'preferences.jsonl',
    });
    expect(renderResults(doc, 'summary')).toMatchObject({
      contentType: 'text/markdown; charset=utf-8',
      filename: 'summary.md',
    });
  });
});
