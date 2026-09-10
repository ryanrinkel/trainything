import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseManifest } from '../../src/core/ingest/manifest.js';
import { ValidationError } from '../../src/core/model.js';

const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));
const read = (rel: string): Promise<string> => readFile(path.join(FIXTURES, rel), 'utf8');

describe('parseManifest', () => {
  it('parses candidates.jsonl (short and long form)', async () => {
    const cards = parseManifest(await read('candidates.jsonl'), { filename: 'candidates.jsonl' });
    expect(cards).toHaveLength(12);
    expect(cards[0]).toEqual({
      ref: 'l0001',
      kind: 'text',
      text: '"You always say that," Ellis muttered, not looking up from the ledger.',
      meta: { src_line: 7 },
    });
    expect(cards[10]?.items).toHaveLength(1);
    expect(cards[11]).toMatchObject({ ref: 'img-01', src: 'sprites/s001.png', prompt: 'Hair correct?' });
  });

  it('parses pairs.jsonl (two long-form cards)', async () => {
    const cards = parseManifest(await read('pairs/pairs.jsonl'), { filename: 'pairs.jsonl' });
    expect(cards).toHaveLength(2);
    expect(cards[0]?.items?.map((i) => i.src)).toEqual(['p1.png', 'p2.png']);
    expect(cards[1]?.items).toHaveLength(2);
  });

  it('skips blank and whitespace-only lines but keeps line numbers', () => {
    const cards = parseManifest('\n{"ref":"a","text":"x"}\n   \n{"ref":"b","text":"y"}\n');
    expect(cards.map((c) => c.ref)).toEqual(['a', 'b']);
    expect(() => parseManifest('\n\n{oops')).toThrow(/^manifest:3: /);
  });

  it('names the first failing line', async () => {
    const text = await read('bad.jsonl');
    let err: unknown;
    try {
      parseManifest(text, { filename: 'bad.jsonl' });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toMatch(/^bad\.jsonl:2: /);
  });

  it('rejects a line that is JSON but not a card', () => {
    expect(() => parseManifest('{"ref":"a","nope":1}', { filename: 'm.jsonl' })).toThrow(
      /^m\.jsonl:1: /,
    );
    expect(() => parseManifest('{"kind":"nope","src":"a.png"}', { filename: 'm.jsonl' })).toThrow(
      ValidationError,
    );
  });
});
