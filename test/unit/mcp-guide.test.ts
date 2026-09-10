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

describe('INSTRUCTIONS', () => {
  it('stays short enough to sit in every agent context', () => {
    expect(INSTRUCTIONS.split('\n').length).toBeLessThanOrEqual(25);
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
});

describe('GUIDE', () => {
  it('stays short enough to read in one go', () => {
    expect(GUIDE.split('\n').length).toBeLessThanOrEqual(120);
  });

  it('names every tool', () => {
    for (const tool of TOOLS) expect(GUIDE).toContain(tool);
  });

  it('covers the formats, the disagreement rule and the ref gotcha', () => {
    for (const term of ['summary', 'labels', 'contested', 'min_reviews_per_card', 'ref']) {
      expect(GUIDE).toContain(term);
    }
  });

  it('covers all three ingest forms', () => {
    for (const form of ['paths', 'manifest', 'cards']) expect(GUIDE).toContain(form);
  });
});
