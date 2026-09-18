import { describe, expect, it } from 'vitest';
import { cardsFromPaths, kindForPath, mimeForPath } from '../../src/core/ingest/paths.js';
import type { CardInput } from '../../src/core/model.js';

describe('kindForPath', () => {
  it('maps the extension tables', () => {
    expect(kindForPath('/a/b/s001.png')).toBe('image');
    expect(kindForPath('x.jpg')).toBe('image');
    expect(kindForPath('x.jpeg')).toBe('image');
    expect(kindForPath('x.gif')).toBe('image');
    expect(kindForPath('x.webp')).toBe('image');
    expect(kindForPath('x.bmp')).toBe('image');
    expect(kindForPath('x.avif')).toBe('image');
    expect(kindForPath('x.svg')).toBe('image');

    expect(kindForPath('x.txt')).toBe('text');
    expect(kindForPath('x.md')).toBe('text');
    expect(kindForPath('x.markdown')).toBe('text');
    expect(kindForPath('x.text')).toBe('text');
    expect(kindForPath('x.rst')).toBe('text');

    for (const e of ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'flac', 'aac', 'opus']) {
      expect(kindForPath(`x.${e}`)).toBe('audio');
    }
    for (const e of ['mp4', 'webm', 'mov', 'm4v', 'mkv']) {
      expect(kindForPath(`x.${e}`)).toBe('video');
    }
  });

  it('falls back to file, and is case-insensitive', () => {
    expect(kindForPath('x.bin')).toBe('file');
    expect(kindForPath('README')).toBe('file');
    expect(kindForPath('x.pdf')).toBe('file');
    expect(kindForPath('X.PNG')).toBe('image');
    expect(kindForPath('X.Mp4')).toBe('video');
  });

  it('ignores URL query strings', () => {
    expect(kindForPath('https://example.com/a/b.png?v=2')).toBe('image');
  });
});

describe('mimeForPath', () => {
  it('maps known extensions', () => {
    expect(mimeForPath('a.png')).toBe('image/png');
    expect(mimeForPath('a.JPG')).toBe('image/jpeg');
    expect(mimeForPath('a.jpeg')).toBe('image/jpeg');
    expect(mimeForPath('a.gif')).toBe('image/gif');
    expect(mimeForPath('a.webp')).toBe('image/webp');
    expect(mimeForPath('a.svg')).toBe('image/svg+xml');
    expect(mimeForPath('a.mp3')).toBe('audio/mpeg');
    expect(mimeForPath('a.wav')).toBe('audio/wav');
    expect(mimeForPath('a.mp4')).toBe('video/mp4');
    expect(mimeForPath('a.webm')).toBe('video/webm');
    expect(mimeForPath('a.json')).toBe('application/json');
    expect(mimeForPath('a.pdf')).toBe('application/pdf');
  });

  it('uses text/plain for text kinds and octet-stream otherwise', () => {
    expect(mimeForPath('a.txt')).toBe('text/plain');
    expect(mimeForPath('a.md')).toBe('text/plain');
    expect(mimeForPath('a.rst')).toBe('text/plain');
    expect(mimeForPath('a.bin')).toBe('application/octet-stream');
    expect(mimeForPath('LICENSE')).toBe('application/octet-stream');
  });
});

describe('cardsFromPaths', () => {
  const paths = ['/out/s001.png', '/out/s002.png', '/out/notes.txt'];

  it('makes one short-form card per path, in order', () => {
    const { cards, warnings } = cardsFromPaths(paths);
    expect(warnings).toEqual([]);
    expect(cards).toEqual([
      { ref: 's001.png', src: '/out/s001.png', kind: 'image' },
      { ref: 's002.png', src: '/out/s002.png', kind: 'image' },
      { ref: 'notes.txt', src: '/out/notes.txt', kind: 'text' },
    ]);
  });

  it('lets a sidecar line matched by basename(src) override ref/prompt/meta/kind', () => {
    const sidecar: CardInput[] = [
      { src: 's001.png', ref: 'mira-hair-01', prompt: 'Is the hair red?', label: 'Mira, hair 01', meta: { seed: 101 } },
    ];
    const { cards, warnings } = cardsFromPaths(paths, sidecar);
    expect(warnings).toEqual([]);
    expect(cards[0]).toEqual({
      ref: 'mira-hair-01',
      prompt: 'Is the hair red?',
      label: 'Mira, hair 01',
      meta: { seed: 101 },
      src: '/out/s001.png',
      kind: 'image',
    });
    // unmatched paths still become plain cards
    expect(cards[1]).toEqual({ ref: 's002.png', src: '/out/s002.png', kind: 'image' });
    expect(cards).toHaveLength(3);
  });

  it('matches a sidecar line by ref when it has no src', () => {
    const sidecar: CardInput[] = [{ ref: 's002.png', prompt: 'by ref' }];
    const { cards, warnings } = cardsFromPaths(paths, sidecar);
    expect(warnings).toEqual([]);
    expect(cards[1]).toEqual({ ref: 's002.png', prompt: 'by ref', src: '/out/s002.png', kind: 'image' });
  });

  it('honours an explicit kind from the sidecar', () => {
    const sidecar: CardInput[] = [{ src: 's001.png', kind: 'file' }];
    const { cards } = cardsFromPaths(paths, sidecar);
    expect(cards[0]).toMatchObject({ ref: 's001.png', kind: 'file' });
  });

  it('takes long-form items from the sidecar wholesale', () => {
    const sidecar: CardInput[] = [
      { src: 's001.png', ref: 'p01', prompt: 'Which?', items: [{ src: 'a.png' }, { src: 'b.png' }] },
    ];
    const { cards } = cardsFromPaths(['/out/s001.png'], sidecar);
    expect(cards[0]).toEqual({
      ref: 'p01',
      prompt: 'Which?',
      items: [{ src: 'a.png' }, { src: 'b.png' }],
    });
    expect(cards[0]).not.toHaveProperty('src');
  });

  it('warns about sidecar lines that match nothing', () => {
    const sidecar: CardInput[] = [
      { src: 's001.png', ref: 'kept' },
      { src: 'gone.png', ref: 'orphan' },
      { prompt: 'nameless' },
    ];
    const { cards, warnings } = cardsFromPaths(paths, sidecar);
    expect(cards).toHaveLength(3);
    expect(warnings).toEqual([
      'sidecar entry orphan matched no file',
      'sidecar entry #3 matched no file',
    ]);
  });
});
