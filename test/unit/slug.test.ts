import { describe, expect, it } from 'vitest';
import { ConflictError, ValidationError } from '../../src/core/model.js';
import { chooseShareToken, explicitSlug, isValidSlug, normalizeSlug, slugify, withSuffix } from '../../src/core/slug.js';

describe('slugify', () => {
  it('turns a title into a link name', () => {
    expect(slugify('Batch 07 sprites')).toBe('batch-07-sprites');
    expect(slugify('Jarvis Visualizer')).toBe('jarvis-visualizer');
    expect(slugify('  Ellis — dialogue candidates!  ')).toBe('ellis-dialogue-candidates');
    expect(slugify('Holmes: attribution pass')).toBe('holmes-attribution-pass');
    expect(slugify('Café résumé')).toBe('cafe-resume');
  });

  it('never returns something too short to be a link', () => {
    expect(slugify('Q1')).toBe('queue');
    expect(slugify('!!!')).toBe('queue');
    expect(slugify('')).toBe('queue');
  });

  it('trims to 40 characters without a dangling dash', () => {
    expect(slugify('x'.repeat(50))).toHaveLength(40);
    // the cut lands on the dash: it goes too
    const onDash = slugify('a'.repeat(39) + ' b');
    expect(onDash).toBe('a'.repeat(39));
    // the cut lands inside a word: a hard cut, still no dangling dash
    const inWord = slugify('a'.repeat(38) + ' bcdef');
    expect(inWord).toBe('a'.repeat(38) + '-b');
  });
});

describe('isValidSlug / explicitSlug', () => {
  it('accepts lowercase letters, digits and inner dashes, 3–40 long', () => {
    expect(isValidSlug('abc')).toBe(true);
    expect(isValidSlug('jarvis-visualizer')).toBe(true);
    expect(isValidSlug('ab')).toBe(false);
    expect(isValidSlug('-abc')).toBe(false);
    expect(isValidSlug('abc-')).toBe(false);
    expect(isValidSlug('Abc')).toBe(false);
    expect(isValidSlug('a_b')).toBe(false);
    expect(isValidSlug('random')).toBe(false);
    expect(isValidSlug('x'.repeat(41))).toBe(false);
  });

  it('normalises what the owner typed, and refuses what cannot become a name', () => {
    expect(explicitSlug('Jarvis Visualizer')).toBe('jarvis-visualizer');
    expect(explicitSlug('jarvisvisualizer')).toBe('jarvisvisualizer');
    expect(() => explicitSlug('ab')).toThrow(ValidationError);
    expect(() => explicitSlug('!!')).toThrow(/link name must be/);
  });

  it('normalizeSlug keeps a queue id from ever passing as a slug', () => {
    expect(normalizeSlug('q_k3m9x2p7q1w4')).toBe('q-k3m9x2p7q1w4');
  });
});

describe('withSuffix', () => {
  it('appends -n and keeps the whole thing within 40', () => {
    expect(withSuffix('batch-07-sprites', 2)).toBe('batch-07-sprites-2');
    const long = withSuffix('x'.repeat(40), 12);
    expect(long).toHaveLength(40);
    expect(long.endsWith('-12')).toBe(true);
  });
});

describe('chooseShareToken', () => {
  const mint = () => 'RANDOMTOKEN';
  const takenSet = (...names: string[]) => async (t: string) => names.includes(t);

  it('derives from the title and suffixes until free', async () => {
    expect(await chooseShareToken({ title: 'Batch 07 sprites', taken: takenSet(), mint })).toBe('batch-07-sprites');
    expect(
      await chooseShareToken({ title: 'Batch 07 sprites', taken: takenSet('batch-07-sprites'), mint }),
    ).toBe('batch-07-sprites-2');
    expect(
      await chooseShareToken({
        title: 'Batch 07 sprites',
        taken: takenSet('batch-07-sprites', 'batch-07-sprites-2'),
        mint,
      }),
    ).toBe('batch-07-sprites-3');
  });

  it('takes an explicit name only when it is free', async () => {
    expect(await chooseShareToken({ slug: 'Jarvis Visualizer', title: 'x', taken: takenSet(), mint })).toBe(
      'jarvis-visualizer',
    );
    await expect(
      chooseShareToken({ slug: 'jarvis-visualizer', title: 'x', taken: takenSet('jarvis-visualizer'), mint }),
    ).rejects.toThrow(ConflictError);
  });

  it('mints a token for "random"', async () => {
    expect(await chooseShareToken({ slug: 'random', title: 'x', taken: takenSet(), mint })).toBe('RANDOMTOKEN');
    expect(await chooseShareToken({ slug: ' Random ', title: 'x', taken: takenSet(), mint })).toBe('RANDOMTOKEN');
  });
});
