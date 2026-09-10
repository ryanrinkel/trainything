/**
 * The CLI's ingest flags are the part a person types by hand, so the parsing
 * is a pure function and this is where it gets pinned: what `--sort` accepts,
 * what a bad value says back, and that the field map only ever contains the
 * flags that were actually given (an empty map means "use the defaults").
 */
import { describe, expect, it } from 'vitest';
import { buildFieldMap, parseCount, parseMetaSpec, parseSortSpec, unescapeSpec } from '../../src/cli/args.js';

describe('parseSortSpec', () => {
  it('reads a bare key as ascending', () => {
    expect(parseSortSpec('meta.confidence')).toEqual([{ by: 'meta.confidence', order: 'asc' }]);
  });

  it('reads several keys, in the order given', () => {
    expect(parseSortSpec('meta.needs_review:desc,meta.confidence')).toEqual([
      { by: 'meta.needs_review', order: 'desc' },
      { by: 'meta.confidence', order: 'asc' },
    ]);
  });

  it('reads an explicit direction either way, and tolerates spaces', () => {
    expect(parseSortSpec('meta.confidence:asc, ref:DESC')).toEqual([
      { by: 'meta.confidence', order: 'asc' },
      { by: 'ref', order: 'desc' },
    ]);
  });

  it('refuses an order that is not asc or desc', () => {
    expect(() => parseSortSpec('ref:sideways')).toThrow(/asc or desc/);
  });

  it('refuses an empty key', () => {
    expect(() => parseSortSpec('ref,,meta.x')).toThrow(/empty key/);
    expect(() => parseSortSpec('')).toThrow(/invalid --sort/);
    expect(() => parseSortSpec(':desc')).toThrow(/no key/);
  });
});

describe('parseCount', () => {
  it('takes a positive whole number', () => {
    expect(parseCount('3', '--limit')).toBe(3);
  });

  it('names the flag when the value is wrong', () => {
    for (const bad of ['0', '-1', '2.5', 'many', '']) {
      expect(() => parseCount(bad, '--limit'), bad).toThrow(/invalid --limit/);
    }
  });
});

describe('parseMetaSpec', () => {
  it('turns a comma list into dot-paths', () => {
    expect(parseMetaSpec('confidence,needs_review')).toEqual(['.confidence', '.needs_review']);
  });

  it('keeps paths that already carry a dot, and takes * for the whole record', () => {
    expect(parseMetaSpec('.meta.chain_id')).toEqual(['.meta.chain_id']);
    expect(parseMetaSpec('*')).toEqual(['*']);
  });
});

describe('unescapeSpec', () => {
  it('gives a template the newline the shell could not', () => {
    expect(unescapeSpec('{context}\\n\\n>> {line}')).toBe('{context}\n\n>> {line}');
  });
});

describe('buildFieldMap', () => {
  it('is undefined when no map flag was given, so the default rules apply', () => {
    expect(buildFieldMap({})).toBeUndefined();
    expect(buildFieldMap({ text: '', ref: undefined })).toBeUndefined();
  });

  it('contains only the flags that were given', () => {
    expect(buildFieldMap({ text: '.line', ref: '.id' })).toEqual({ text: '.line', ref: '.id' });
  });

  it('carries every single-item flag through, unescaping templates', () => {
    expect(
      buildFieldMap({
        text: '{context}\\n\\n>> {line}',
        ref: '.id',
        prompt: 'Is {interlocutor} in character?',
        kind: 'text',
        meta: 'confidence,needs_review',
      }),
    ).toEqual({
      kind: 'text',
      text: '{context}\n\n>> {line}',
      ref: '.id',
      prompt: 'Is {interlocutor} in character?',
      meta: ['.confidence', '.needs_review'],
    });
  });

  it('turns the pair flags into two item maps', () => {
    expect(buildFieldMap({ a: '.answer_a', b: '.answer_b', ref: '.id' })).toEqual({
      items: [{ text: '.answer_a' }, { text: '.answer_b' }],
      ref: '.id',
    });
    expect(buildFieldMap({ aSrc: '.left', bSrc: '.right', kind: 'image' })).toEqual({
      items: [
        { kind: 'image', src: '.left' },
        { kind: 'image', src: '.right' },
      ],
    });
  });

  it('refuses half a pair, a body and a pair together, and an unknown kind', () => {
    expect(() => buildFieldMap({ a: '.answer_a' })).toThrow(/both sides/);
    expect(() => buildFieldMap({ a: '.a', b: '.b', text: '.line' })).toThrow(/not both/);
    expect(() => buildFieldMap({ kind: 'sprite' })).toThrow(/invalid --kind/);
  });
});
