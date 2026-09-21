/**
 * The dependency-free ZIP writer (plan §12 D1). Two kinds of check, because
 * one of them is only as good as our own reading of the spec:
 *
 *  - read it back with test/helpers/zip-reader.ts, which parses the records a
 *    real reader parses, so the test says something even without python3;
 *  - hand the bytes to python's `zipfile`, which is a reader nobody here
 *    wrote, and make it agree.
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ZIP_MAX_BYTES, ZIP_MAX_ENTRIES, zipStream, zipTooLarge, type ZipEntry } from '../../src/server/zip.js';
import { hasPythonZipfile, readEocd, readZipEntries } from '../helpers/zip-reader.js';

/** python3 is optional on a dev box; the parsing tests stand without it. */
const PYTHON = hasPythonZipfile();

function entry(name: string, body: string | Uint8Array): ZipEntry {
  const bytes = typeof body === 'string' ? new Uint8Array(Buffer.from(body, 'utf8')) : body;
  return { name, size: bytes.byteLength, read: async () => bytes };
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value !== undefined) chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

describe('zipTooLarge', () => {
  it('passes an archive the classic format can hold', () => {
    expect(zipTooLarge([{ name: 'results.json', size: 1024 }])).toBeUndefined();
    expect(zipTooLarge([])).toBeUndefined();
  });

  it('names `trainything results --out` for a single entry over 4 GiB', () => {
    const message = zipTooLarge([{ name: 'blobs/big.mp4', size: ZIP_MAX_BYTES + 1 }]);
    expect(message).toContain('blobs/big.mp4');
    expect(message).toContain('trainything results --out');
  });

  it('refuses a running total over 4 GiB', () => {
    const half = Math.floor(ZIP_MAX_BYTES / 2) + 1;
    const message = zipTooLarge([
      { name: 'a', size: half },
      { name: 'b', size: half },
    ]);
    expect(message).toContain('trainything results --out');
  });

  it('refuses more entries than the 16-bit counter can hold', () => {
    const many = Array.from({ length: ZIP_MAX_ENTRIES + 1 }, (_, i) => ({ name: `f${i}`, size: 1 }));
    expect(zipTooLarge(many)).toContain('trainything results --out');
  });
});

describe('zipStream', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'tt-zip-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3, 255, 254]);
  const entries = (): ZipEntry[] => [
    entry('results.json', '{\n  "trainything": "1"\n}\n'),
    entry('blobs/aa11.png', png),
    entry('blobs/bb22.txt', 'Ellis leans on the railing — and says nothing.\n'),
  ];

  it('writes every entry stored, with a central directory that points at it', async () => {
    const zip = await collect(zipStream(entries()));
    const eocd = readEocd(zip);
    expect(eocd.entries).toBe(3);

    const files = readZipEntries(zip);
    expect(files.map((f) => f.name)).toEqual(['results.json', 'blobs/aa11.png', 'blobs/bb22.txt']);
    expect(files[0]?.body.toString('utf8')).toBe('{\n  "trainything": "1"\n}\n');
    expect(new Uint8Array(files[1]?.body ?? Buffer.alloc(0))).toEqual(png);
    expect(files[2]?.body.toString('utf8')).toContain('railing — and says nothing');
    // Stored: the bytes on disk are the bytes in, so the archive is at least
    // as big as its contents.
    expect(zip.byteLength).toBeGreaterThan(files.reduce((n, f) => n + f.size, 0));
  });

  it('is an empty but valid archive when there is nothing to write', async () => {
    const zip = await collect(zipStream([]));
    expect(zip.byteLength).toBe(22);
    expect(readEocd(zip)).toEqual({ entries: 0, size: 0, offset: 0 });
  });

  it('reads one entry at a time, only when it is pulled', async () => {
    const read: string[] = [];
    const lazy: ZipEntry[] = ['a', 'b', 'c'].map((name) => ({
      name,
      size: 1,
      read: async () => {
        read.push(name);
        return new Uint8Array([65]);
      },
    }));

    const reader = zipStream(lazy).getReader();
    await reader.read(); // the first local header
    expect(read).toEqual(['a']);
    await reader.read(); // its bytes — still one blob in memory
    expect(read).toEqual(['a']);
    await reader.cancel();
  });

  it('is byte-for-byte reproducible for the same input', async () => {
    const at = new Date('2026-09-20T12:34:56.000Z');
    const first = await collect(zipStream(entries(), { at }));
    const second = await collect(zipStream(entries(), { at }));
    expect(first.equals(second)).toBe(true);
  });

  it.skipIf(!PYTHON)("passes python's zipfile, which nobody here wrote", async () => {
    const file = path.join(dir, 'bundle.zip');
    await writeFile(file, await collect(zipStream(entries(), { at: new Date('2026-09-20T12:34:56.000Z') })));

    // -t reports the first bad CRC or header; a non-zero exit fails the test.
    execFileSync('python3', ['-m', 'zipfile', '-t', file], { stdio: 'pipe' });

    const outDir = path.join(dir, 'out');
    execFileSync('python3', ['-m', 'zipfile', '-e', file, outDir], { stdio: 'pipe' });
    expect(await readFile(path.join(outDir, 'results.json'), 'utf8')).toBe('{\n  "trainything": "1"\n}\n');
    expect(new Uint8Array(await readFile(path.join(outDir, 'blobs', 'aa11.png')))).toEqual(png);
    expect(await readFile(path.join(outDir, 'blobs', 'bb22.txt'), 'utf8')).toContain('railing — and says nothing');

    const listing = execFileSync('python3', ['-m', 'zipfile', '-l', file], { encoding: 'utf8' });
    expect(listing).toContain('blobs/aa11.png');
  });
});
