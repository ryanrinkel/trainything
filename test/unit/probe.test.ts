import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LARGE_ITEM_BYTES, ffprobeAvailable, probeImage, probeMedia } from '../../src/infra/probe.js';

const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));

/** 1 second of 8 kHz mono 8-bit PCM — a real WAV without needing ffmpeg. */
function wavOneSecond(): Buffer {
  const sampleRate = 8000;
  const data = Buffer.alloc(sampleRate, 128);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate, 28); // byte rate
  header.writeUInt16LE(1, 32); // block align
  header.writeUInt16LE(8, 34); // bits per sample
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

describe('probeImage', () => {
  it('reads PNG dimensions', async () => {
    const small = new Uint8Array(await readFile(path.join(FIXTURES, 'sprites/s001.png')));
    expect(probeImage(small)).toEqual({ width: 64, height: 64 });
    const big = new Uint8Array(await readFile(path.join(FIXTURES, 'sprites/s012.png')));
    expect(probeImage(big)).toEqual({ width: 512, height: 512 });
    const wide = new Uint8Array(await readFile(path.join(FIXTURES, 'sprites/s010.png')));
    expect(probeImage(wide)).toEqual({ width: 128, height: 96 });
  });

  it('returns null on garbage rather than throwing', () => {
    expect(probeImage(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toBeNull();
    expect(probeImage(new Uint8Array(0))).toBeNull();
    expect(probeImage(new TextEncoder().encode('not an image, just prose'))).toBeNull();
  });
});

describe('probeMedia', () => {
  let dir = '';
  let wav = '';

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'trainything-probe-'));
    wav = path.join(dir, 'tone.wav');
    await writeFile(wav, wavOneSecond());
  });

  afterAll(async () => {
    if (dir !== '') await rm(dir, { recursive: true, force: true });
  });

  it('degrades to null when ffprobe cannot be found', async () => {
    const savedPath = process.env['PATH'];
    process.env['PATH'] = '';
    try {
      await expect(probeMedia(wav, 'audio')).resolves.toEqual({ duration_ms: null });
      await expect(ffprobeAvailable()).resolves.toBe(false);
    } finally {
      if (savedPath === undefined) delete process.env['PATH'];
      else process.env['PATH'] = savedPath;
    }
  });

  it('returns null for a file ffprobe cannot parse', async () => {
    const junk = path.join(dir, 'junk.wav');
    await writeFile(junk, 'definitely not audio');
    await expect(probeMedia(junk, 'audio')).resolves.toEqual({ duration_ms: null });
    await expect(probeMedia(path.join(dir, 'missing.mp4'), 'video')).resolves.toEqual({
      duration_ms: null,
    });
  });

  it('reads a duration when ffprobe is installed', async () => {
    if (!(await ffprobeAvailable())) {
      console.warn('probe.test: ffprobe not on PATH — skipping the duration assertion');
      return;
    }
    const { duration_ms } = await probeMedia(wav, 'audio');
    expect(duration_ms).not.toBeNull();
    expect(duration_ms ?? 0).toBeGreaterThan(900);
    expect(duration_ms ?? 0).toBeLessThan(1100);
  });
});

describe('LARGE_ITEM_BYTES', () => {
  it('is 20 MB (design §14 q3)', () => {
    expect(LARGE_ITEM_BYTES).toBe(20 * 1024 * 1024);
  });
});
