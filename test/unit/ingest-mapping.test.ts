import { describe, expect, it } from 'vitest';
import {
  getPath,
  isPath,
  mapRecords,
  parseCsv,
  renderTemplate,
  resolveSpec,
  selectArray,
} from '../../src/core/ingest/mapping.js';
import { ValidationError } from '../../src/core/model.js';

const CHAT = {
  messages: [
    { role: 'user', content: 'Where did you put the maps?' },
    { role: 'assistant', content: 'Under the seat.' },
  ],
  metadata: { pair_id: 'dp-001', confidence: 0.88 },
};

describe('getPath', () => {
  it('walks dotted keys, with or without the leading dot', () => {
    const rec = { meta: { chain_id: 'ch-01' }, n: 3, flag: false, nothing: null };
    expect(getPath(rec, 'meta.chain_id')).toBe('ch-01');
    expect(getPath(rec, '.meta.chain_id')).toBe('ch-01');
    expect(getPath(rec, '.n')).toBe(3);
    expect(getPath(rec, '.flag')).toBe(false);
    expect(getPath(rec, '.nothing')).toBeNull();
    expect(getPath(rec, '')).toBe(rec);
  });

  it('indexes arrays, counting from the end for negative indexes', () => {
    const rec = { turns: [{ text: 'first' }, { text: 'middle' }, { text: 'last' }] };
    expect(getPath(rec, 'turns[0].text')).toBe('first');
    expect(getPath(rec, '.turns[-1].text')).toBe('last');
    expect(getPath(rec, '.turns[-3].text')).toBe('first');
    expect(getPath(CHAT, '.messages[-1].content')).toBe('Under the seat.');
    expect(getPath({ grid: [[1, 2], [3, 4]] }, '.grid[1][0]')).toBe(3);
  });

  it('is undefined when anything on the way is missing', () => {
    const rec = { a: { b: 1 }, list: [1] };
    expect(getPath(rec, '.a.c')).toBeUndefined();
    expect(getPath(rec, '.nope.deeper')).toBeUndefined();
    expect(getPath(rec, '.list[3]')).toBeUndefined();
    expect(getPath(rec, '.list[-4]')).toBeUndefined();
    expect(getPath(rec, '.a[0]')).toBeUndefined();
    expect(getPath(rec, '.a.b.c')).toBeUndefined();
    expect(getPath(undefined, '.a')).toBeUndefined();
    expect(getPath('a string', '.a')).toBeUndefined();
  });
});

describe('isPath', () => {
  it('is true only for specs starting with a dot', () => {
    expect(isPath('.line')).toBe(true);
    expect(isPath('.')).toBe(true);
    expect(isPath('{line}')).toBe(false);
    expect(isPath('line')).toBe(false);
    expect(isPath('')).toBe(false);
  });
});

describe('renderTemplate', () => {
  it('substitutes every placeholder', () => {
    const rec = { speaker: 'Ellis', line: 'You always say that', turns: [{ text: 'hi' }] };
    expect(renderTemplate('{speaker}: {line}', rec)).toBe('Ellis: You always say that');
    expect(renderTemplate('{.speaker} said {turns[0].text}', rec)).toBe('Ellis said hi');
    expect(renderTemplate('no placeholders', rec)).toBe('no placeholders');
  });

  it('stringifies scalars, empties null and undefined, and JSONs objects', () => {
    const rec = { n: 3, ok: true, nil: null, obj: { a: 1 }, list: [1, 2] };
    expect(renderTemplate('{n}/{ok}', rec)).toBe('3/true');
    expect(renderTemplate('[{nil}]', rec)).toBe('[]');
    expect(renderTemplate('[{missing}]', rec)).toBe('[]');
    expect(renderTemplate('{obj}', rec)).toBe('{"a":1}');
    expect(renderTemplate('{list}', rec)).toBe('[1,2]');
  });

  it('treats {{ and }} as literal braces', () => {
    expect(renderTemplate('{{not a path}}', { 'not a path': 'x' })).toBe('{not a path}');
    expect(renderTemplate('{{{line}}}', { line: 'x' })).toBe('{x}');
    expect(renderTemplate('an unclosed { brace', {})).toBe('an unclosed { brace');
  });
});

describe('resolveSpec', () => {
  it('keeps the raw value for a path and renders a template', () => {
    const rec = { confidence: 0.42, line: 'x' };
    expect(resolveSpec('.confidence', rec)).toBe(0.42);
    expect(resolveSpec('{confidence}', rec)).toBe('0.42');
    expect(resolveSpec('.missing', rec)).toBeUndefined();
    expect(resolveSpec('>> {line}', rec)).toBe('>> x');
  });
});

describe('parseCsv', () => {
  it('reads a header row and keys every row by it', () => {
    expect(parseCsv('id,text,score\nr1,hello,0.5\nr2,bye,0.9\n')).toEqual([
      { id: 'r1', text: 'hello', score: '0.5' },
      { id: 'r2', text: 'bye', score: '0.9' },
    ]);
  });

  it('handles quotes, embedded commas and newlines, doubled quotes and CRLF', () => {
    const csv = 'id,text\r\n' + 'r1,"Under the seat, where you left them."\r\n' + 'r2,"line one\nline two"\r\n' + 'r3,"She said ""nobody"" and meant it."\r\n';
    expect(parseCsv(csv)).toEqual([
      { id: 'r1', text: 'Under the seat, where you left them.' },
      { id: 'r2', text: 'line one\nline two' },
      { id: 'r3', text: 'She said "nobody" and meant it.' },
    ]);
  });

  it('pads short rows and ignores an empty file or a trailing newline', () => {
    expect(parseCsv('')).toEqual([]);
    expect(parseCsv('\n')).toEqual([]);
    expect(parseCsv('id,text,score')).toEqual([]);
    expect(parseCsv('id,text,score\nr1,only text')).toEqual([{ id: 'r1', text: 'only text', score: '' }]);
    expect(parseCsv('﻿id\nr1\n')).toEqual([{ id: 'r1' }]);
  });
});

describe('selectArray', () => {
  it('returns an array document as is', () => {
    const doc = [{ id: 'a' }, { id: 'b' }];
    expect(selectArray(doc)).toBe(doc);
    expect(selectArray(doc, 'data.pairs')).toBe(doc);
  });

  it('follows select into an object', () => {
    const doc = { data: { pairs: [{ id: 'n1' }] }, generated_at: 'now' };
    expect(selectArray(doc, 'data.pairs')).toEqual([{ id: 'n1' }]);
    expect(() => selectArray(doc, 'data.missing')).toThrow(ValidationError);
    expect(() => selectArray(doc, 'generated_at')).toThrow(/not an array/);
  });

  it('uses the one top-level array when there is exactly one', () => {
    expect(selectArray({ version: 1, pairs: [{ id: 'a' }] })).toEqual([{ id: 'a' }]);
  });

  it('refuses an ambiguous document, naming the keys', () => {
    expect(() => selectArray({ generated_at: 'now', data: { pairs: [] } })).toThrow(
      /keys: generated_at, data/,
    );
    expect(() => selectArray({ pairs: [], rejects: [] })).toThrow(/several top-level arrays \(pairs, rejects\)/);
    expect(() => selectArray('nope')).toThrow(ValidationError);
  });
});

describe('mapRecords with the default map', () => {
  const records = [
    { id: 'p1', line: 'first line', confidence: 0.4 },
    { id: 'p2', line: 'second line', confidence: 0.9 },
  ];

  it('takes ref from .id and text from .line, keeping the rest in meta', () => {
    for (const map of [undefined, {}]) {
      const { cards, warnings } = mapRecords(records, map);
      expect(warnings).toEqual([]);
      expect(cards).toEqual([
        { ref: 'p1', meta: { id: 'p1', confidence: 0.4 }, text: 'first line' },
        { ref: 'p2', meta: { id: 'p2', confidence: 0.9 }, text: 'second line' },
      ]);
    }
  });

  it('prefers text, then line, then content, and falls back to .ref then the index', () => {
    const { cards } = mapRecords(
      [{ text: 'a' }, { ref: 'r2', line: 'b' }, { content: 'c' }, { id: 7, content: 'd' }],
      undefined,
    );
    expect(cards.map((c) => c.ref)).toEqual(['1', 'r2', '3', '7']);
    expect(cards.map((c) => c.text)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('renders chat-format records and finds the ref in metadata', () => {
    const { cards, warnings } = mapRecords([CHAT], undefined);
    expect(warnings).toEqual([]);
    expect(cards[0]?.ref).toBe('dp-001');
    expect(cards[0]?.text).toBe('USER: Where did you put the maps?\n\nASSISTANT: Under the seat.');
    // nothing is lost: everything but the text field rides along
    expect(cards[0]?.meta).toEqual({ metadata: { pair_id: 'dp-001', confidence: 0.88 } });
  });

  it('takes a src when there is no text at all', () => {
    const { cards } = mapRecords([{ id: 'a', src: 'out/a.png', seed: 3 }], undefined);
    expect(cards[0]).toEqual({ ref: 'a', src: 'out/a.png', meta: { id: 'a', seed: 3 } });
  });

  it('throws naming the record and its keys when nothing can be the text', () => {
    expect(() => mapRecords([{ id: 'a', line: 'ok' }, { id: 'b', payload: 1 }], undefined)).toThrow(
      /record #2: no text found — give map\.text \(record keys: id, payload\)/,
    );
    expect(() => mapRecords(['just a string'], undefined)).toThrow(ValidationError);
  });
});

describe('mapRecords with an explicit map', () => {
  const records = [
    { id: 'p1', speaker: 'Ellis', line: 'You always say that', confidence: 0.42, needs_review: false },
    { id: 'p2', speaker: 'Mira', line: 'Then say it back', confidence: 0.91, needs_review: true },
  ];

  it('renders a template into text and copies meta paths under their last segment', () => {
    const { cards, warnings } = mapRecords(records, {
      ref: '.id',
      text: '{speaker}: {line}',
      meta: ['.confidence', '.needs_review'],
    });
    expect(warnings).toEqual([]);
    expect(cards).toEqual([
      { ref: 'p1', meta: { confidence: 0.42, needs_review: false }, text: 'Ellis: You always say that' },
      { ref: 'p2', meta: { confidence: 0.91, needs_review: true }, text: 'Mira: Then say it back' },
    ]);
  });

  it('stores a nested meta path under its last segment and ["*"] copies the record', () => {
    const nested = [{ id: 'p1', line: 'x', meta: { chain_id: 'ch-01' }, turns: [{ text: 't' }] }];
    const { cards } = mapRecords(nested, { text: '.line', meta: ['.meta.chain_id', '.turns[0].text', '.gone'] });
    expect(cards[0]?.meta).toEqual({ chain_id: 'ch-01', text: 't' });

    const { cards: all } = mapRecords(nested, { text: '.line', meta: ['*'] });
    expect(all[0]?.meta).toEqual(nested[0]);
  });

  it('stringifies a non-string text and carries kind and prompt through', () => {
    const { cards } = mapRecords([{ id: 'a', n: 3, obj: { x: 1 }, q: 'Good?' }], {
      ref: '.id',
      text: '.n',
      kind: 'text',
      prompt: '.q',
    });
    expect(cards[0]).toMatchObject({ ref: 'a', text: '3', kind: 'text', prompt: 'Good?' });
    expect(cards[0]).not.toHaveProperty('label');

    const { cards: json } = mapRecords([{ obj: { x: 1 } }], { text: '.obj' });
    expect(json[0]?.text).toBe('{"x":1}');
  });

  it('reads the body the default way when the map names only ref and meta', () => {
    const { cards } = mapRecords([{ id: 'p1', line: 'a line', confidence: 0.5 }], {
      ref: '{id}-v2',
      meta: ['.confidence'],
    });
    expect(cards[0]).toEqual({ ref: 'p1-v2', meta: { confidence: 0.5 }, text: 'a line' });
  });

  it('produces long-form items, even for a single item map', () => {
    const pairs = [{ id: 'p1', a: 'left', b: 'right', a_ref: 'cand-a', b_ref: 'cand-b' }];
    const { cards } = mapRecords(
      pairs,
      { ref: '.id', items: [{ text: '.a', ref: '.a_ref' }, { text: '.b', ref: '.b_ref', meta: ['.id'] }] },
      { mode: 'pair' },
    );
    expect(cards[0]).toEqual({
      ref: 'p1',
      items: [
        { text: 'left', ref: 'cand-a' },
        { text: 'right', ref: 'cand-b', meta: { id: 'p1' } },
      ],
    });

    const { cards: one } = mapRecords([{ id: 'p1', line: 'x' }], { items: [{ text: '.line', kind: 'text' }] });
    expect(one[0]).toEqual({ ref: 'p1', items: [{ kind: 'text', text: 'x' }] });
  });

  it('refuses an item map whose arity does not match the mode', () => {
    expect(() => mapRecords([{ a: 1 }], { items: [{ text: '.a' }] }, { mode: 'pair' })).toThrow(
      /map\.items: pair mode needs exactly 2 item maps, got 1/,
    );
  });

  it('skips records with no value for the mapped text, counting them once', () => {
    const { cards, warnings } = mapRecords(
      [{ id: 'a', line: 'kept' }, { id: 'b' }, { id: 'c', line: '  ' }, { id: 'd', line: null }],
      { ref: '.id', text: '.line' },
    );
    expect(cards.map((c) => c.ref)).toEqual(['a']);
    expect(warnings).toEqual(['text: 3 records had no value at .line and were skipped']);
  });

  it('skips a record when one half of a pair is missing', () => {
    const { cards, warnings } = mapRecords(
      [{ a: 'l', b: 'r' }, { a: 'l' }],
      { items: [{ text: '.a' }, { text: '.b' }] },
      { mode: 'pair' },
    );
    expect(cards).toHaveLength(1);
    expect(warnings).toEqual(['items[1].text: 1 record had no value at .b and was skipped']);
  });

  it('falls back to the record index when a ref is missing or unusable', () => {
    const { cards, warnings } = mapRecords(
      [{ id: 'a', line: '1' }, { id: { nested: true }, line: '2' }, { line: '3' }],
      { ref: '.id', text: '.line' },
    );
    expect(cards.map((c) => c.ref)).toEqual(['a', '2', '3']);
    expect(warnings).toEqual(['ref: 2 records had no usable value at .id and used the record index instead']);
  });

  it('maps a label from a path or a template, and says once when it is missing', () => {
    const records = [
      { id: 'a', text: 'x', emotion: 'happy' },
      { id: 'b', text: 'y', emotion: 'sad' },
      { id: 'c', text: 'z' },
    ];
    const templated = mapRecords(records, { label: 'Emotion: {emotion}' });
    expect(templated.cards.map((c) => c.label)).toEqual(['Emotion: happy', 'Emotion: sad', 'Emotion: ']);

    const pathed = mapRecords(records, { label: '.emotion' });
    expect(pathed.cards.map((c) => c.label)).toEqual(['happy', 'sad', undefined]);
    expect(pathed.warnings).toEqual(['label: 1 record had no value at .emotion and show no label']);
  });

  it('never throws for a missing prompt, it just says so once', () => {
    const { cards, warnings } = mapRecords([{ line: 'a' }, { line: 'b', q: 'Good?' }], {
      text: '.line',
      prompt: '.q',
    });
    expect(cards[0]?.prompt).toBeUndefined();
    expect(cards[1]?.prompt).toBe('Good?');
    expect(warnings).toEqual([`prompt: 1 record had no value at .q and use the queue's default prompt`]);
  });
});
