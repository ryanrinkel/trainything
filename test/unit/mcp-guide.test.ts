/**
 * The instructions text is the product surface an agent meets first (design
 * §8.3, plan P3: "write it as the first thing an agent that has never seen
 * TrainyThing reads"). These are the mechanical guards — length, and that
 * nothing an agent needs to name has fallen out of the text. The judgement
 * call (can an agent run design §5's two walkthroughs from this alone?) is a
 * cold read, not an assertion.
 */
import { describe, expect, it } from 'vitest';
import { GUIDE, INSTRUCTIONS } from '../../src/mcp/guide.js';

const TOOLS = [
  'create_queue',
  'add_cards',
  'share_queue',
  'get_status',
  'get_results',
  'close_queue',
  'list_queues',
] as const;

/** The words an agent has to know exist before it can ask for them. */
const FIELDS = ['from', 'prompt', 'target', 'sort', 'limit'] as const;

describe('INSTRUCTIONS', () => {
  it('stays short enough to sit in every agent context', () => {
    expect(INSTRUCTIONS.split('\n').length).toBeLessThanOrEqual(30);
  });

  it('names every tool', () => {
    for (const tool of TOOLS) expect(INSTRUCTIONS).toContain(tool);
  });

  it('says what to do with the link and how not to wait', () => {
    expect(INSTRUCTIONS.toLowerCase()).toContain('verbatim');
    expect(INSTRUCTIONS.toLowerCase()).toContain('poll');
  });

  it('points at the guide resource', () => {
    expect(INSTRUCTIONS).toContain('trainything://guide');
  });

  it('names the fields a queue is built out of', () => {
    for (const word of FIELDS) expect(INSTRUCTIONS, word).toContain(word);
  });

  it('says to settle the questions with the user first', () => {
    expect(INSTRUCTIONS).toContain('Before you create a queue, know the answers to');
    expect(INSTRUCTIONS.toLowerCase()).toContain('ask the user');
  });
});

describe('GUIDE', () => {
  it('stays short enough to read in one go', () => {
    expect(GUIDE.split('\n').length).toBeLessThanOrEqual(210);
  });

  it('names every tool', () => {
    for (const tool of TOOLS) expect(GUIDE).toContain(tool);
  });

  it('covers the formats, the disagreement rule and the ref gotcha', () => {
    for (const term of ['summary', 'labels', 'contested', 'min_reviews_per_card', 'ref']) {
      expect(GUIDE).toContain(term);
    }
  });

  it('covers all four ingest forms', () => {
    for (const form of ['from', 'paths', 'manifest', 'cards']) expect(GUIDE).toContain(form);
  });

  it('names the fields a queue is built out of', () => {
    for (const word of FIELDS) expect(GUIDE, word).toContain(word);
  });

  it('names every mode and what each one yields', () => {
    for (const mode of ['single', 'pair', 'choose', 'select', 'match']) expect(GUIDE, mode).toContain(`\`${mode}\``);
    // The two things `choose` and `match` cannot be used without.
    expect(GUIDE).toContain('options');
    expect(GUIDE).toContain('side: "left" | "right"');
  });

  it('shows propose-then-verify, the pattern a second pass needs', () => {
    expect(GUIDE).toContain('label: ".pick"');
    expect(GUIDE).toContain('order: "asc"');
  });

  it('opens with the checklist and shows a worked mapping', () => {
    expect(GUIDE).toContain('## Before you create a queue, know the answers to');
    expect(GUIDE).toContain('ask the user');
    expect(GUIDE).toContain('map: {ref: ".id"');
    expect(GUIDE).toContain('sort: [{by: "meta.needs_review", order: "desc"}');
  });
});
