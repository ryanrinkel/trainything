import { describe, expect, it } from 'vitest';
import { normalizeCards } from '../../src/core/ingest/inline.js';
import { ValidationError, type CardInput } from '../../src/core/model.js';

const single = { mode: 'single', startIndex: 0 } as const;
const pair = { mode: 'pair', startIndex: 0 } as const;

describe('normalizeCards — forms', () => {
  it('accepts short form', () => {
    const { cards } = normalizeCards([{ ref: 's042', kind: 'image', src: './out/s042.png', prompt: 'Hair correct?' }], single);
    expect(cards).toEqual([
      {
        ref: 's042',
        prompt: 'Hair correct?',
        label: null,
        meta: {},
        items: [{ kind: 'image', ref: 's042.png', meta: {}, src: './out/s042.png', text: null }],
      },
    ]);
  });

  it('keeps a trimmed label, and treats a blank one as none', () => {
    const { cards } = normalizeCards(
      [
        { ref: 'happy', kind: 'video', src: './clips/happy.mp4', label: '  happy ' },
        { ref: 'sad', kind: 'video', src: './clips/sad.mp4', label: '   ' },
      ],
      single,
    );
    expect(cards.map((c) => c.label)).toEqual(['happy', null]);
  });

  it('accepts long form', () => {
    const { cards } = normalizeCards(
      [{ ref: 'p07', prompt: 'Which is more on-model?', items: [{ src: './a.png', ref: 'a' }, { src: './b.png', ref: 'b' }] }],
      pair,
    );
    expect(cards[0]?.items.map((i) => [i.kind, i.ref])).toEqual([
      ['image', 'a'],
      ['image', 'b'],
    ]);
  });

  it('rejects a card with both forms', () => {
    expect(() => normalizeCards([{ ref: 'x', src: 'a.png', items: [{ src: 'b.png' }] }], single)).toThrow(
      /card x: has both short-form fields and items\[\]/,
    );
  });

  it('rejects a card with neither form', () => {
    let err: unknown;
    try {
      normalizeCards([{ prompt: 'nothing here' }], single);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toMatch(/card #1: empty card/);
  });
});

describe('normalizeCards — kind inference', () => {
  it('uses the explicit kind first', () => {
    const { cards } = normalizeCards([{ kind: 'file', src: 'a.png' }], single);
    expect(cards[0]?.items[0]?.kind).toBe('file');
  });

  it('infers text from a text payload', () => {
    const { cards } = normalizeCards([{ text: 'hello' }], single);
    expect(cards[0]?.items[0]).toMatchObject({ kind: 'text', text: 'hello', src: null });
  });

  it('infers from the src extension', () => {
    const { cards } = normalizeCards([{ src: 'a.mp4' }, { src: 'b.txt' }, { src: 'c.bin' }], {
      mode: 'single',
      startIndex: 0,
    });
    expect(cards.map((c) => c.items[0]?.kind)).toEqual(['video', 'text', 'file']);
  });

  it('defaults a blob: src to kind file, with the sha as ref', () => {
    const sha = 'a'.repeat(64);
    const { cards } = normalizeCards([{ src: `blob:${sha}` }], single);
    expect(cards[0]?.items[0]).toMatchObject({ kind: 'file', ref: sha, src: `blob:${sha}` });
    expect(cards[0]?.ref).toBe(sha);
  });

  it('rejects an item with nothing to infer from', () => {
    expect(() => normalizeCards([{ items: [{ meta: { a: 1 } }] }], single)).toThrow(/cannot infer kind/);
  });

  it('rejects a non-text item with no src, and a text item with neither text nor src', () => {
    expect(() => normalizeCards([{ kind: 'image' }], single)).toThrow(/image item needs src/);
    expect(() => normalizeCards([{ kind: 'text' }], single)).toThrow(/text item needs text or src/);
  });
});

describe('normalizeCards — ref defaults', () => {
  it('takes the card ref from the first item when that item has a src', () => {
    const { cards } = normalizeCards([{ src: '/out/s001.png' }], single);
    expect(cards[0]?.ref).toBe('s001.png');
    expect(cards[0]?.items[0]?.ref).toBe('s001.png');
  });

  it('falls back to card-<n> counting from startIndex for inline text', () => {
    const { cards } = normalizeCards([{ text: 'one' }, { text: 'two' }], { mode: 'single', startIndex: 12 });
    expect(cards.map((c) => c.ref)).toEqual(['card-13', 'card-14']);
    // one item: the item inherits the card's ref
    expect(cards[0]?.items[0]?.ref).toBe('card-13');
  });

  it('suffixes inline-text item refs when a card has several items', () => {
    const { cards } = normalizeCards([{ ref: 'pref-1', items: [{ text: 'a' }, { text: 'b' }] }], pair);
    expect(cards[0]?.items.map((i) => i.ref)).toEqual(['pref-1:1', 'pref-1:2']);
  });

  it('never overrides an explicit ref', () => {
    const { cards } = normalizeCards([{ ref: 'mine', items: [{ src: 'a.png', ref: 'left' }] }], single);
    expect(cards[0]?.ref).toBe('mine');
    expect(cards[0]?.items[0]?.ref).toBe('left');
  });

  it('derives an item ref from an http URL', () => {
    const { cards } = normalizeCards([{ src: 'https://example.com/a/b.png?v=2' }], single);
    expect(cards[0]?.items[0]).toMatchObject({ kind: 'image', ref: 'b.png' });
  });
});

describe('normalizeCards — mode arity', () => {
  it('requires exactly one item in single mode', () => {
    const input: CardInput[] = [{ ref: 'two-up', items: [{ src: 'a.png' }, { src: 'b.png' }] }];
    expect(() => normalizeCards(input, single)).toThrow(/card two-up: single mode needs exactly 1 item, got 2/);
  });

  it('requires exactly two items in pair mode', () => {
    expect(() => normalizeCards([{ src: 'a.png' }], pair)).toThrow(
      /card #1: pair mode needs exactly 2 items, got 1/,
    );
    expect(() =>
      normalizeCards([{ ref: 'p', items: [{ src: 'a.png' }, { src: 'b.png' }, { src: 'c.png' }] }], pair),
    ).toThrow(/card p: pair mode needs exactly 2 items, got 3/);
  });
});

describe('normalizeCards — defaults', () => {
  it('defaults meta to {} and empty prompts to null', () => {
    const { cards, warnings } = normalizeCards([{ src: 'a.png', prompt: '   ' }], single);
    expect(warnings).toEqual([]);
    expect(cards[0]?.prompt).toBeNull();
    expect(cards[0]?.meta).toEqual({});
    expect(cards[0]?.items[0]?.meta).toEqual({});
  });

  it('keeps card and item meta separate', () => {
    const { cards } = normalizeCards(
      [{ ref: 'c', meta: { card: 1 }, items: [{ src: 'a.png', meta: { item: 2 } }] }],
      single,
    );
    expect(cards[0]?.meta).toEqual({ card: 1 });
    expect(cards[0]?.items[0]?.meta).toEqual({ item: 2 });
  });
});
