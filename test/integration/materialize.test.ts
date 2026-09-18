import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AddCardsRequestSchema,
  ValidationError,
  type AddCardsRequest,
  type Mode,
  type NewCard,
} from '../../src/core/model.js';
import { expandPaths, ingestRequest, loadSidecars, materialize, scanFolder } from '../../src/infra/materialize.js';
import { MemoryBlobMetaStore, MemoryBlobStore } from '../helpers/memory-blobs.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FIXTURES = path.join(ROOT, 'test/fixtures');

let blobs: MemoryBlobStore;
let store: MemoryBlobMetaStore;
let tmp = '';

beforeEach(() => {
  blobs = new MemoryBlobStore();
  store = new MemoryBlobMetaStore();
});

beforeAll(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'trainything-materialize-'));
});

afterAll(async () => {
  if (tmp !== '') await rm(tmp, { recursive: true, force: true });
});

async function ingest(
  req: AddCardsRequest,
  opts: { mode?: Mode; startIndex?: number; fetchImpl?: typeof fetch } = {},
): Promise<{ cards: NewCard[]; warnings: string[] }> {
  return ingestRequest({
    req,
    mode: opts.mode ?? 'single',
    startIndex: opts.startIndex ?? 0,
    blobs,
    store,
    serverCwd: ROOT,
    ...(opts.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {}),
  });
}

describe('expandPaths', () => {
  it('expands a directory to its sorted regular files, skipping the sidecar', async () => {
    const files = await expandPaths(['test/fixtures/sprites-sidecar'], ROOT);
    expect(files.map((f) => path.basename(f))).toEqual(['hair_1.png', 'hair_2.png', 'hair_3.png']);
    expect(files.every((f) => path.isAbsolute(f))).toBe(true);
  });

  it('expands globs, sorted, and deduplicates in first-seen order', async () => {
    const files = await expandPaths(
      ['test/fixtures/sprites/s01*.png', 'test/fixtures/sprites/s001.png', 'test/fixtures/sprites/s01*.png'],
      ROOT,
    );
    expect(files.map((f) => path.basename(f))).toEqual(['s010.png', 's011.png', 's012.png', 's001.png']);
  });

  it('throws a ValidationError naming a path that does not exist', async () => {
    await expect(expandPaths(['nope/missing.png'], ROOT)).rejects.toThrow(ValidationError);
    await expect(expandPaths(['nope/missing.png'], ROOT)).rejects.toThrow(
      new RegExp(`path not found: ${path.join(ROOT, 'nope/missing.png')}`),
    );
  });
});

describe('loadSidecars', () => {
  it('finds items.jsonl next to the files', async () => {
    const files = await expandPaths(['test/fixtures/sprites-sidecar'], ROOT);
    const sidecar = await loadSidecars(files);
    expect(sidecar).toHaveLength(3);
    expect(sidecar?.[0]).toMatchObject({ ref: 'mira-hair-01', src: 'hair_1.png' });
  });

  it('is undefined when no directory has one', async () => {
    const files = await expandPaths(['test/fixtures/sprites'], ROOT);
    await expect(loadSidecars(files)).resolves.toBeUndefined();
  });
});

describe('ingest by paths', () => {
  it('turns a folder of sprites into 12 blob-backed image cards', async () => {
    const { cards, warnings } = await ingest({ paths: ['test/fixtures/sprites'], cwd: ROOT });
    expect(warnings).toEqual([]);
    expect(cards).toHaveLength(12);
    expect(cards.map((c) => c.ref)).toEqual([
      's001.png', 's002.png', 's003.png', 's004.png', 's005.png', 's006.png',
      's007.png', 's008.png', 's009.png', 's010.png', 's011.png', 's012.png',
    ]);

    for (const card of cards) {
      expect(card.id).toMatch(/^c_/);
      expect(card.items).toHaveLength(1);
      const item = card.items[0]!;
      expect(item.id).toMatch(/^i_/);
      expect(item.kind).toBe('image');
      expect(item.mime).toBe('image/png');
      expect(item.blob_sha).toMatch(/^[0-9a-f]{64}$/);
      expect(item.text).toBeNull();
      expect(item.width).toBeGreaterThan(0);
      expect(item.height).toBeGreaterThan(0);
      // the bytes really landed in the blob store, with metadata recorded
      expect(await blobs.has(item.blob_sha!)).toBe(true);
      const meta = await store.getBlobMeta(item.blob_sha!);
      expect(meta).toMatchObject({ sha256: item.blob_sha, mime: 'image/png' });
      expect(meta!.bytes).toBeGreaterThan(0);
    }

    // the odd sizes in the fixture set come through
    const byRef = new Map(cards.map((c) => [c.ref, c.items[0]!]));
    expect(byRef.get('s001.png')).toMatchObject({ width: 64, height: 64 });
    expect(byRef.get('s009.png')).toMatchObject({ width: 48, height: 48 });
    expect(byRef.get('s010.png')).toMatchObject({ width: 128, height: 96 });
    expect(byRef.get('s011.png')).toMatchObject({ width: 320, height: 240 });
    expect(byRef.get('s012.png')).toMatchObject({ width: 512, height: 512 });
  });

  it('accepts a glob', async () => {
    const { cards } = await ingest({ paths: ['test/fixtures/sprites/s00*.png'] });
    expect(cards).toHaveLength(9);
    expect(cards[0]?.ref).toBe('s001.png');
    expect(cards[8]?.ref).toBe('s009.png');
  });

  it('applies an items.jsonl sidecar', async () => {
    const { cards, warnings } = await ingest({ paths: ['test/fixtures/sprites-sidecar'] });
    expect(warnings).toEqual([]);
    expect(cards).toHaveLength(3);
    expect(cards.map((c) => c.ref)).toEqual(['mira-hair-01', 'mira-hair-02', 'mira-hair-03']);
    expect(cards.map((c) => c.prompt)).toEqual([
      'Is the hair red?',
      'Is the hair red?',
      'Is the scarf green?',
    ]);
    expect(cards.map((c) => c.meta)).toEqual([{ seed: 101 }, { seed: 102 }, { seed: 103 }]);
    expect(cards[0]?.items[0]).toMatchObject({ kind: 'image', mime: 'image/png', ref: 'hair_1.png' });
  });

  it('deduplicates identical files into one blob', async () => {
    const dupe = path.join(tmp, 'dupe.png');
    await writeFile(dupe, await readFile(path.join(FIXTURES, 'sprites/s001.png')));
    const { cards } = await ingest({ paths: [path.join(FIXTURES, 'sprites/s001.png'), dupe] });
    expect(cards).toHaveLength(2);
    expect(cards[0]?.items[0]?.blob_sha).toBe(cards[1]?.items[0]?.blob_sha);
    expect(blobs.blobs.size).toBe(1);
  });
});

describe('ingest by manifest', () => {
  it('parses candidates.jsonl and resolves srcs against the manifest directory', async () => {
    const { cards, warnings } = await ingest({ manifest: 'test/fixtures/candidates.jsonl' });
    expect(warnings).toEqual([]);
    expect(cards).toHaveLength(12);

    const first = cards[0]!;
    expect(first.ref).toBe('l0001');
    expect(first.meta).toEqual({ src_line: 7 });
    expect(first.items[0]).toMatchObject({
      kind: 'text',
      mime: 'text/plain',
      blob_sha: null,
      width: null,
      height: null,
    });
    expect(first.items[0]?.text).toContain('Ellis muttered');

    const longForm = cards[10]!;
    expect(longForm.ref).toBe('l0011');
    expect(longForm.prompt).toBe('Does this sound like Ellis?');
    expect(longForm.items[0]).toMatchObject({ ref: 'l0011-a', kind: 'text' });

    const image = cards[11]!;
    expect(image.ref).toBe('img-01');
    expect(image.items[0]).toMatchObject({
      kind: 'image',
      mime: 'image/png',
      width: 64,
      height: 64,
      ref: 's001.png',
    });
    expect(image.items[0]?.blob_sha).toMatch(/^[0-9a-f]{64}$/);
  });

  it('handles a pair-mode manifest', async () => {
    const { cards } = await ingest({ manifest: 'test/fixtures/pairs/pairs.jsonl' }, { mode: 'pair' });
    expect(cards).toHaveLength(2);
    expect(cards[0]?.items.map((i) => i.ref)).toEqual(['a', 'b']);
    expect(cards[0]?.items.every((i) => i.blob_sha !== null)).toBe(true);
    // the same manifest in single mode is a mode error that names the card
    await expect(ingest({ manifest: 'test/fixtures/pairs/pairs.jsonl' })).rejects.toThrow(
      /card p01: single mode needs exactly 1 item, got 2/,
    );
  });

  it('reports the failing line of a bad manifest', async () => {
    await expect(ingest({ manifest: 'test/fixtures/bad.jsonl' })).rejects.toThrow(/bad\.jsonl:2: /);
  });

  it('names a manifest that does not exist', async () => {
    await expect(ingest({ manifest: 'test/fixtures/nope.jsonl' })).rejects.toThrow(
      /manifest not found: .*nope\.jsonl/,
    );
  });
});

describe('ingest inline cards', () => {
  it('stores inline text without touching the blob store', async () => {
    const { cards } = await ingest({
      cards: [
        { ref: 'l1', kind: 'text', text: 'first line', meta: { src_line: 1 } },
        { text: 'second line' },
      ],
    }, { startIndex: 4 });
    expect(cards).toHaveLength(2);
    expect(cards[0]?.items[0]).toMatchObject({ kind: 'text', text: 'first line', blob_sha: null, mime: 'text/plain' });
    expect(cards[1]?.ref).toBe('card-6');
    expect(blobs.blobs.size).toBe(0);
    expect(store.metas.size).toBe(0);
  });

  it('reads a text item given as a file path', async () => {
    const txt = path.join(tmp, 'line.txt');
    await writeFile(txt, 'from a file\n');
    const { cards } = await ingest({ cards: [{ ref: 't1', src: txt }] });
    expect(cards[0]?.items[0]).toMatchObject({
      kind: 'text',
      text: 'from a file\n',
      blob_sha: null,
      mime: 'text/plain',
    });
  });

  it('names a local file that does not exist', async () => {
    const missing = path.join(tmp, 'ghost.png');
    await expect(ingest({ cards: [{ ref: 'g', src: missing }] })).rejects.toThrow(ValidationError);
    await expect(ingest({ cards: [{ ref: 'g', src: missing }] })).rejects.toThrow(
      new RegExp(`file not found: ${missing}`),
    );
  });

  it('resolves a relative src against baseDir', async () => {
    const { cards } = await materialize({
      inputs: [{ ref: 'rel', src: 'sprites/s002.png' }],
      baseDir: FIXTURES,
      mode: 'single',
      startIndex: 0,
      blobs,
      store,
    });
    expect(cards[0]?.items[0]).toMatchObject({ kind: 'image', mime: 'image/png', width: 64 });
  });
});

describe('ingest blob: sources', () => {
  it('reuses an already-uploaded blob and its recorded mime', async () => {
    const bytes = new Uint8Array(await readFile(path.join(FIXTURES, 'sprites/s012.png')));
    const { sha256, bytes: size } = await blobs.put(bytes);
    await store.putBlobMeta({ sha256, mime: 'image/png', bytes: size, created_at: new Date().toISOString() });

    const { cards } = await ingest({ cards: [{ ref: 'uploaded', kind: 'image', src: `blob:${sha256}` }] });
    expect(cards[0]?.items[0]).toMatchObject({
      kind: 'image',
      blob_sha: sha256,
      mime: 'image/png',
      width: 512,
      height: 512,
    });
  });

  it('defaults an unrecorded blob to application/octet-stream and kind file', async () => {
    const { sha256 } = await blobs.put(new TextEncoder().encode('opaque bytes'));
    const { cards } = await ingest({ cards: [{ src: `blob:${sha256}` }] });
    expect(cards[0]?.ref).toBe(sha256);
    expect(cards[0]?.items[0]).toMatchObject({
      kind: 'file',
      blob_sha: sha256,
      mime: 'application/octet-stream',
    });
    expect(await store.getBlobMeta(sha256)).toMatchObject({ mime: 'application/octet-stream' });
  });

  it('rejects a blob that was never uploaded', async () => {
    const sha = 'f'.repeat(64);
    await expect(ingest({ cards: [{ ref: 'x', src: `blob:${sha}` }] })).rejects.toThrow(
      new RegExp(`blob not found: ${sha}`),
    );
  });
});

describe('ingest http(s) sources', () => {
  it('fetches and stores the bytes at add time', async () => {
    const bytes = new Uint8Array(await readFile(path.join(FIXTURES, 'sprites/s011.png')));
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      calls.push(String(input));
      return new Response(bytes, { status: 200, headers: { 'content-type': 'image/png; charset=binary' } });
    };

    const { cards } = await ingest(
      { cards: [{ ref: 'remote', src: 'https://example.com/art/s011.png?v=2' }] },
      { fetchImpl },
    );
    expect(calls).toEqual(['https://example.com/art/s011.png?v=2']);
    const item = cards[0]!.items[0]!;
    expect(item).toMatchObject({ kind: 'image', mime: 'image/png', width: 320, height: 240, ref: 's011.png' });
    expect(await blobs.has(item.blob_sha!)).toBe(true);
    expect(await store.getBlobMeta(item.blob_sha!)).toMatchObject({ mime: 'image/png' });
  });

  it('falls back to the extension when the response has no content-type', async () => {
    const bytes = new Uint8Array(await readFile(path.join(FIXTURES, 'sprites/s001.png')));
    const fetchImpl: typeof fetch = async () => new Response(bytes, { status: 200 });
    const { cards } = await ingest({ cards: [{ src: 'https://example.com/a.png' }] }, { fetchImpl });
    expect(cards[0]?.items[0]?.mime).toBe('image/png');
  });

  it('turns a non-2xx into a ValidationError naming the URL', async () => {
    const fetchImpl: typeof fetch = async () => new Response('nope', { status: 404 });
    await expect(
      ingest({ cards: [{ ref: 'gone', src: 'https://example.com/missing.png' }] }, { fetchImpl }),
    ).rejects.toThrow(/fetch failed for https:\/\/example\.com\/missing\.png: HTTP 404/);
  });
});

describe('large items', () => {
  it('warns instead of refusing (design §14 q3)', async () => {
    const big = path.join(tmp, 'big.bin');
    const handle = await open(big, 'w');
    await handle.truncate(21 * 1024 * 1024);
    await handle.close();

    const { cards, warnings } = await ingest({ cards: [{ ref: 'big-clip', kind: 'file', src: big }] });
    expect(cards).toHaveLength(1);
    expect(cards[0]?.items[0]?.blob_sha).toMatch(/^[0-9a-f]{64}$/);
    // the warning names the *item* ref — the oversized thing, not the card
    expect(cards[0]?.items[0]?.ref).toBe('big.bin');
    expect(warnings).toEqual(['big.bin: 21 MB exceeds 20 MB; will be slow over a tunnel']);

    // a small file gets no warning
    const small = path.join(tmp, 'small.bin');
    await writeFile(small, 'tiny');
    const quiet = await ingest({ cards: [{ ref: 'small', kind: 'file', src: small }] });
    expect(quiet.warnings).toEqual([]);
  });
});

describe('ingestRequest dispatch', () => {
  it('requires exactly one of paths, manifest, cards', async () => {
    await expect(ingest({})).rejects.toThrow(/exactly one of paths, manifest, or cards/);
    await expect(ingest({ paths: ['test/fixtures/sprites'], cards: [] })).rejects.toThrow(
      /exactly one of paths, manifest, or cards/,
    );
  });

  it('resolves relative paths against req.cwd, not the server cwd', async () => {
    const { cards } = await ingest({ paths: ['s00*.png'], cwd: path.join(FIXTURES, 'sprites') });
    expect(cards).toHaveLength(9);
  });
});

describe('ingest from a records file', () => {
  it('maps a JSON array with a template, then sorts and limits it', async () => {
    // The shape a review pass actually wants: flagged lines first, and among
    // them the least confident first, three at a time.
    const req = AddCardsRequestSchema.parse({
      from: 'test/fixtures/from/pairs.json',
      map: {
        ref: '.id',
        text: '{interlocutor} said: {context}\n\n>> {line}',
        meta: ['.confidence', '.needs_review', '.chain_id'],
      },
      sort: [{ by: 'meta.needs_review', order: 'desc' }, { by: 'meta.confidence' }],
      limit: 3,
    });

    const { cards, warnings } = await ingest(req);
    expect(cards.map((c) => c.ref)).toEqual(['p4', 'p2', 'p3']);
    expect(warnings).toEqual(['dropped 3 cards (limit/sample)']);

    expect(cards[0]?.meta).toEqual({ confidence: 0.77, needs_review: true, chain_id: 'ch-02' });
    expect(cards[2]?.meta).toEqual({ confidence: 0.15, needs_review: false, chain_id: 'ch-02' });
    expect(cards[0]?.items[0]).toMatchObject({ kind: 'text', mime: 'text/plain', blob_sha: null });
    expect(cards[0]?.items[0]?.text).toBe(
      'Mira said: They watched the ridge through the scope.\n\n>> "I counted three, not four."',
    );
  });

  it('reads chat-format JSONL with no map at all', async () => {
    const { cards, warnings } = await ingest({ from: 'test/fixtures/from/chat.jsonl' });
    expect(warnings).toEqual([]);
    expect(cards.map((c) => c.ref)).toEqual(['dp-001', 'dp-002', 'dp-003']);
    expect(cards[0]?.items[0]?.text).toBe(
      'USER: Where did you put the maps?\n\nASSISTANT: Under the seat, where you left them.',
    );
    expect(cards[2]?.items[0]?.text).toContain('SYSTEM: Stay in character as Ellis.');
    // nothing from the record is lost
    expect(cards[0]?.meta).toEqual({ metadata: { pair_id: 'dp-001', chain_id: 'ch-01', confidence: 0.88 } });
  });

  it('reads a CSV with the default map, keeping the other columns in meta', async () => {
    const { cards, warnings } = await ingest({ from: 'test/fixtures/from/rows.csv' });
    expect(warnings).toEqual([]);
    expect(cards).toHaveLength(4);
    expect(cards.map((c) => c.ref)).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(cards[0]?.items[0]?.text).toBe('Under the seat, where you left them.');
    expect(cards[2]?.items[0]?.text).toBe('She said "nobody" and meant it.');
    // CSV has no types: the score arrives as the string it was written as
    expect(cards[0]?.meta).toEqual({ id: 'r1', score: '0.88' });
  });

  it('selects the array inside a nested JSON document', async () => {
    const { cards } = await ingest({ from: 'test/fixtures/from/nested.json', select: 'data.pairs' });
    expect(cards.map((c) => c.ref)).toEqual(['n1', 'n2']);
    expect(cards[0]?.items[0]?.text).toContain('Hold the door');
    expect(cards[1]?.meta).toEqual({ id: 'n2', confidence: 0.8 });
  });

  it('refuses a nested document without select, naming the keys', async () => {
    await expect(ingest({ from: 'test/fixtures/from/nested.json' })).rejects.toThrow(ValidationError);
    await expect(ingest({ from: 'test/fixtures/from/nested.json' })).rejects.toThrow(
      /keys: generated_at, data.*pass select/,
    );
  });

  it('names a from file that does not exist, and refuses two sources', async () => {
    await expect(ingest({ from: 'test/fixtures/from/nope.json' })).rejects.toThrow(
      /from: file not found: .*nope\.json/,
    );
    await expect(ingest({ from: 'test/fixtures/from/rows.csv', cards: [] })).rejects.toThrow(
      /exactly one of paths, manifest, or cards/,
    );
  });

  it('resolves a mapped relative src against the from file directory', async () => {
    const dir = path.join(tmp, 'from-src');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'a.png'), await readFile(path.join(FIXTURES, 'sprites/s010.png')));
    await writeFile(path.join(dir, 'shots.json'), JSON.stringify([{ id: 'shot-1', src: 'a.png' }]));

    const { cards } = await ingest({ from: path.join(dir, 'shots.json') });
    expect(cards[0]?.ref).toBe('shot-1');
    expect(cards[0]?.items[0]).toMatchObject({ kind: 'image', mime: 'image/png', width: 128, height: 96 });
  });

  it('maps pair-mode items out of one record', async () => {
    const file = path.join(tmp, 'candidates.json');
    await writeFile(
      file,
      JSON.stringify([{ id: 'p01', q: 'Which is more on-model?', a: 'first draft', b: 'second draft' }]),
    );
    const { cards } = await ingest(
      {
        from: file,
        map: {
          ref: '.id',
          prompt: '.q',
          items: [
            { text: '.a', ref: 'a' },
            { text: '.b', ref: 'b' },
          ],
        },
      },
      { mode: 'pair' },
    );
    expect(cards[0]?.prompt).toBe('Which is more on-model?');
    expect(cards[0]?.items.map((i) => i.ref)).toEqual(['a', 'b']);
    expect(cards[0]?.items.map((i) => i.text)).toEqual(['first draft', 'second draft']);
  });
});

describe('sort, limit and sample on the other sources', () => {
  it('samples a manifest source', async () => {
    const { cards, warnings } = await ingest({ manifest: 'test/fixtures/candidates.jsonl', sample: 2 });
    expect(cards).toHaveLength(2);
    expect(warnings).toContain('dropped 10 cards (limit/sample)');
  });

  it('sorts the paths source by ref', async () => {
    const { cards, warnings } = await ingest({
      paths: ['test/fixtures/sprites/s01*.png'],
      sort: [{ by: 'ref', order: 'desc' }],
    });
    expect(cards.map((c) => c.ref)).toEqual(['s012.png', 's011.png', 's010.png']);
    expect(warnings).toEqual([]);
  });

  it('limits inline cards and says how many it dropped', async () => {
    const { cards, warnings } = await ingest({
      cards: [{ text: 'one' }, { text: 'two' }, { text: 'three' }],
      limit: 1,
    });
    expect(cards).toHaveLength(1);
    expect(warnings).toEqual(['dropped 2 cards (limit/sample)']);
  });
});

describe('scanFolder', () => {
  it('counts what add would pick up, by kind, and notices the sidecar', async () => {
    expect(await scanFolder(path.join(FIXTURES, 'sprites-sidecar'))).toEqual({
      counts: { image: 3 },
      total: 3,
      sidecar: true,
    });
    expect(await scanFolder(path.join(FIXTURES, 'from'))).toEqual({
      counts: { file: 4 },
      total: 4,
      sidecar: false,
    });
  });

  it('reports an empty scan for a missing directory', async () => {
    expect(await scanFolder(path.join(FIXTURES, 'nope'))).toEqual({ counts: {}, total: 0, sidecar: false });
  });
});
