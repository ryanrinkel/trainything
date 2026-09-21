/**
 * Drag-and-drop add (plan §12 D2). The upload loop is a component; the rules
 * are here, and they are the part that can silently do the wrong thing: which
 * files become blobs, which are read inline, when a manifest takes over, and
 * how a manifest's `src` finds the blob that was just uploaded for it.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_BLOB_BYTES,
  basename,
  cardsFromTexts,
  cardsFromUploads,
  kindFor,
  planDrop,
  rewriteSources,
} from '../../src/ui/owner/cards.js';

function file(name: string, size = 1024, type = ''): { name: string; size: number; type: string } {
  return { name, size, type };
}

describe('kindFor', () => {
  it('believes the MIME type first', () => {
    expect(kindFor(file('a.bin', 10, 'image/png'))).toBe('image');
    expect(kindFor(file('a.bin', 10, 'video/mp4'))).toBe('video');
    expect(kindFor(file('a.bin', 10, 'audio/mpeg'))).toBe('audio');
    expect(kindFor(file('a.bin', 10, 'text/plain'))).toBe('text');
  });

  it('falls back to the extension when the browser has no idea', () => {
    expect(kindFor(file('sprite.png'))).toBe('image');
    expect(kindFor(file('clip.mov'))).toBe('video');
    expect(kindFor(file('line.md'))).toBe('text');
    expect(kindFor(file('weights.safetensors'))).toBe('file');
  });
});

describe('planDrop', () => {
  it('reads text inline and uploads everything else', () => {
    const plan = planDrop([file('a.png'), file('note.txt'), file('thing.bin')], 'single');
    expect(plan.uploads.map((f) => f.name)).toEqual(['a.png', 'thing.bin']);
    expect(plan.texts.map((f) => f.name)).toEqual(['note.txt']);
    expect(plan.manifests).toEqual([]);
    expect(plan.errors).toEqual([]);
  });

  it('lets a manifest take over, and treats the rest as its blobs', () => {
    const plan = planDrop([file('items.jsonl'), file('a.png'), file('line.txt')], 'single');
    expect(plan.manifests.map((f) => f.name)).toEqual(['items.jsonl']);
    expect(plan.uploads.map((f) => f.name)).toEqual(['a.png', 'line.txt']);
    expect(plan.texts).toEqual([]);
  });

  it('warns about a file that will crawl over a tunnel', () => {
    const plan = planDrop([file('big.mp4', 25 * 1024 * 1024, 'video/mp4')], 'single');
    expect(plan.errors).toEqual([]);
    expect(plan.warnings).toHaveLength(1);
    expect(plan.warnings[0]).toContain('large over a tunnel');
  });

  it('refuses a file over the server limit, naming the limit', () => {
    const plan = planDrop([file('huge.mp4', MAX_BLOB_BYTES + 1, 'video/mp4')], 'single');
    expect(plan.errors).toHaveLength(1);
    expect(plan.errors[0]).toContain('200 MB');
  });

  it('refuses plain files for a pair queue and says what to drop instead', () => {
    const plan = planDrop([file('a.png'), file('b.png')], 'pair');
    expect(plan.errors[0]).toContain('manifest with two items per card');
  });

  it('lets a manifest through for a pair queue', () => {
    const plan = planDrop([file('pairs.jsonl'), file('a.png'), file('b.png')], 'pair');
    expect(plan.errors).toEqual([]);
  });

  it('says so when the drop was empty', () => {
    expect(planDrop([], 'single').errors).toHaveLength(1);
  });
});

describe('cards from a plain drop', () => {
  it('makes one card per uploaded file, typed and referenced by name', () => {
    expect(
      cardsFromUploads([
        { file: file('a.png', 10, 'image/png'), sha256: 'aaa' },
        { file: file('clip.mp4', 10, 'video/mp4'), sha256: 'bbb' },
      ]),
    ).toEqual([
      { ref: 'a.png', kind: 'image', src: 'blob:aaa' },
      { ref: 'clip.mp4', kind: 'video', src: 'blob:bbb' },
    ]);
  });

  it('carries short text in the card instead of a blob', () => {
    expect(cardsFromTexts([{ file: file('line.txt'), text: 'hello' }])).toEqual([
      { ref: 'line.txt', kind: 'text', text: 'hello' },
    ]);
  });
});

describe('rewriteSources', () => {
  const shas = new Map([
    ['a.png', 'aaa'],
    ['b.png', 'bbb'],
  ]);

  it('points a manifest at the blobs dropped with it, matching on basename', () => {
    expect(rewriteSources([{ ref: 'one', kind: 'image', src: './out/a.png' }], shas)).toEqual([
      { ref: 'one', kind: 'image', src: 'blob:aaa' },
    ]);
  });

  it('rewrites both items of a pair card', () => {
    expect(
      rewriteSources(
        [{ ref: 'pair-1', items: [{ src: 'a.png' }, { src: 'renders/b.png' }] }],
        shas,
      ),
    ).toEqual([{ ref: 'pair-1', items: [{ src: 'blob:aaa' }, { src: 'blob:bbb' }] }]);
  });

  it('leaves a source with no match alone, for the server to resolve or refuse', () => {
    expect(rewriteSources([{ ref: 'x', src: '/data/elsewhere.png' }], shas)).toEqual([
      { ref: 'x', src: '/data/elsewhere.png' },
    ]);
  });

  it('never touches a source that is already a blob, or a text card', () => {
    expect(
      rewriteSources(
        [
          { ref: 'y', src: 'blob:ccc' },
          { ref: 'z', kind: 'text', text: 'a line' },
        ],
        shas,
      ),
    ).toEqual([
      { ref: 'y', src: 'blob:ccc' },
      { ref: 'z', kind: 'text', text: 'a line' },
    ]);
  });
});

describe('basename', () => {
  it('handles both separators', () => {
    expect(basename('out/renders/a.png')).toBe('a.png');
    expect(basename('C:\\renders\\a.png')).toBe('a.png');
    expect(basename('a.png')).toBe('a.png');
  });
});
