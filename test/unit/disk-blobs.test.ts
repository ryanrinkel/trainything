import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DiskBlobStore } from '../../src/infra/disk-blobs.js';

describe('DiskBlobStore', () => {
  let dir: string;
  let blobs: DiskBlobStore;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'tt-blobs-'));
    blobs = new DiskBlobStore(path.join(dir, 'blobs'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('puts bytes, dedupes by digest and round-trips them', async () => {
    const data = new TextEncoder().encode('hello sprites');
    const expected = createHash('sha256').update(data).digest('hex');

    const first = await blobs.put(data);
    expect(first).toEqual({ sha256: expected, bytes: data.byteLength });

    const second = await blobs.put(data);
    expect(second).toEqual(first);
    expect(await readdir(path.join(dir, 'blobs'))).toEqual([expected]);

    expect(await blobs.has(expected)).toBe(true);
    expect(await blobs.size(expected)).toBe(data.byteLength);
    expect(new TextDecoder().decode(await blobs.read(expected))).toBe('hello sprites');
    expect(blobs.localPath(expected)).toBe(path.join(dir, 'blobs', expected));
  });

  it('reports absent blobs', async () => {
    const missing = 'f'.repeat(64);
    expect(await blobs.has(missing)).toBe(false);
    expect(await blobs.size(missing)).toBeUndefined();
  });

  it('streams a file in and dedupes with put()', async () => {
    const src = path.join(dir, 'sprite.png');
    const bytes = new Uint8Array(70_000).fill(7);
    await writeFile(src, bytes);
    const expected = createHash('sha256').update(bytes).digest('hex');

    const put = await blobs.putFile(src);
    expect(put).toEqual({ sha256: expected, bytes: bytes.byteLength });
    expect(await blobs.putFile(src)).toEqual(put);
    expect(await blobs.put(bytes)).toEqual(put);
    expect(await readdir(path.join(dir, 'blobs'))).toEqual([expected]);
    expect((await blobs.read(expected)).byteLength).toBe(bytes.byteLength);
  });

  it('leaves no temp files behind', async () => {
    await blobs.put(new TextEncoder().encode('a'));
    const entries = await readdir(path.join(dir, 'blobs'));
    expect(entries.filter((e) => e.startsWith('.tmp-'))).toEqual([]);
  });
});
