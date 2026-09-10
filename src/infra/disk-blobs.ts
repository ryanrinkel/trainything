/**
 * BlobStore on disk: `<dir>/<sha256>` (design §11.2, §8.7).
 *
 * Content addressed, so a write is only ever "create if absent". Writes go to
 * a temp file in the same directory and are renamed into place, so a crash
 * never leaves a half-written blob under a name that claims to be its hash.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, copyFile, rename, rm, stat, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { BlobStore } from '../core/blobs.js';

export class DiskBlobStore implements BlobStore {
  constructor(private readonly dir: string) {}

  localPath(sha256: string): string {
    return path.join(this.dir, sha256);
  }

  private tempPath(): string {
    return path.join(this.dir, `.tmp-${randomBytes(8).toString('hex')}`);
  }

  private async ensureDir(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
  }

  async has(sha256: string): Promise<boolean> {
    return (await this.size(sha256)) !== undefined;
  }

  async size(sha256: string): Promise<number | undefined> {
    try {
      const s = await stat(this.localPath(sha256));
      return s.size;
    } catch {
      return undefined;
    }
  }

  async read(sha256: string): Promise<Uint8Array> {
    return new Uint8Array(await readFile(this.localPath(sha256)));
  }

  async put(data: Uint8Array): Promise<{ sha256: string; bytes: number }> {
    await this.ensureDir();
    const sha256 = createHash('sha256').update(data).digest('hex');
    const dest = this.localPath(sha256);
    const bytes = data.byteLength;
    if (await this.has(sha256)) return { sha256, bytes };

    const tmp = this.tempPath();
    try {
      await writeFile(tmp, data, { mode: 0o644 });
      await rename(tmp, dest);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    return { sha256, bytes };
  }

  async putFile(filePath: string): Promise<{ sha256: string; bytes: number }> {
    await this.ensureDir();
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of createReadStream(filePath)) {
      const buf = chunk as Buffer;
      hash.update(buf);
      bytes += buf.byteLength;
    }
    const sha256 = hash.digest('hex');
    const dest = this.localPath(sha256);
    if (await this.has(sha256)) return { sha256, bytes };

    const tmp = this.tempPath();
    try {
      await copyFile(filePath, tmp);
      await rename(tmp, dest);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    return { sha256, bytes };
  }
}
