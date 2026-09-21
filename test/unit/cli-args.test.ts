/**
 * The CLI's ingest flags are the part a person types by hand, so the parsing
 * is a pure function and this is where it gets pinned: what `--sort` accepts,
 * what a bad value says back, and that the field map only ever contains the
 * flags that were actually given (an empty map means "use the defaults").
 */
import { describe, expect, it } from 'vitest';
import { buildFieldMap, parseCount, parseInlineOptions, parseMetaSpec, parseMode, parseOptionsJson, parseSortSpec, unescapeSpec } from '../../src/cli/args.js';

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

describe('buildFieldMap — label', () => {
  // `--label` was declared, documented and parsed, but cli.ts never passed it
  // through, so it silently did nothing (fixed 2026-09-21). It is the seam the
  // propose-then-verify pattern runs on — the model's pick goes on the card —
  // so it is pinned here as well as in the map builder.
  it('carries a label spec into the map', () => {
    expect(buildFieldMap({ label: '.pick' })).toEqual({ label: '.pick' });
    expect(buildFieldMap({ text: '.line', label: '{emotion} ({confidence})' })).toEqual({
      text: '.line',
      label: '{emotion} ({confidence})',
    });
  });

  it('ignores a blank one, as it does every other spec', () => {
    expect(buildFieldMap({ label: '' })).toBeUndefined();
  });
});

describe('parseMode', () => {
  it('takes every mode by name', () => {
    for (const mode of ['single', 'pair', 'choose', 'select', 'match'] as const) {
      expect(parseMode(mode)).toBe(mode);
    }
  });

  it('names what was allowed', () => {
    expect(() => parseMode('rank')).toThrow(/invalid --mode: rank \(want one of single, pair, choose, select, match\)/);
  });
});

describe('parseInlineOptions', () => {
  it('takes id:Label pairs', () => {
    expect(parseInlineOptions('happy:Happy,angry:Angry')).toEqual([
      { id: 'happy', label: 'Happy' },
      { id: 'angry', label: 'Angry' },
    ]);
  });

  it('takes a bare word as both id and label', () => {
    expect(parseInlineOptions('yes, no, maybe')).toEqual([
      { id: 'yes', label: 'yes' },
      { id: 'no', label: 'no' },
      { id: 'maybe', label: 'maybe' },
    ]);
  });

  it('splits on the first colon only, so a label may hold punctuation', () => {
    expect(parseInlineOptions('smug:Smug: pleased with himself,happy:Happy')[0]).toEqual({
      id: 'smug',
      label: 'Smug: pleased with himself',
    });
  });

  it('slugifies a bare multi-word answer into an id', () => {
    expect(parseInlineOptions('Very sure,Not sure')[0]).toEqual({ id: 'very-sure', label: 'Very sure' });
  });

  it('needs at least two, and refuses the reserved id', () => {
    expect(() => parseInlineOptions('happy')).toThrow(/names 1 option\(s\); at least 2 are needed/);
    expect(() => parseInlineOptions('skip:Skip,happy:Happy')).toThrow(/"skip" is reserved/);
  });

  it('refuses an id the schema will not take', () => {
    expect(() => parseInlineOptions('Happy Face:Happy,sad:Sad')).toThrow(/invalid --options/);
  });
});

describe('parseOptionsJson', () => {
  it('takes a JSON array, hints and all', () => {
    const text = '[{"id":"happy","label":"Happy","hint":"playful"},{"id":"sad","label":"Sad"}]';
    expect(parseOptionsJson(text, 'emotions.json')).toEqual([
      { id: 'happy', label: 'Happy', hint: 'playful' },
      { id: 'sad', label: 'Sad' },
    ]);
  });

  it('also takes {"options": [...]}, which is what a person writes by hand', () => {
    const text = '{"options":[{"id":"a","label":"A"},{"id":"b","label":"B"}]}';
    expect(parseOptionsJson(text, 'o.json')).toHaveLength(2);
  });

  it('names the file when it cannot be read', () => {
    expect(() => parseOptionsJson('not json', 'emotions.json')).toThrow(/invalid --options file emotions.json/);
    expect(() => parseOptionsJson('{"a":1}', 'emotions.json')).toThrow(/expected a JSON array/);
    expect(() => parseOptionsJson('[{"id":"a","label":"A"}]', 'emotions.json')).toThrow(/invalid --options file/);
  });
});
