/**
 * In-memory BlobStore + blob-metadata store for tests. Same contract as
 * infra/disk-blobs.ts, no disk: ingest tests exercise the seam, not the FS.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { BlobStore } from '../../src/core/blobs.js';
import type { BlobMeta } from '../../src/core/model.js';

export class MemoryBlobStore implements BlobStore {
  readonly blobs = new Map<string, Uint8Array>();

  async put(data: Uint8Array): Promise<{ sha256: string; bytes: number }> {
    const sha256 = createHash('sha256').update(data).digest('hex');
    if (!this.blobs.has(sha256)) this.blobs.set(sha256, data);
    return { sha256, bytes: data.byteLength };
  }

  async putFile(path: string): Promise<{ sha256: string; bytes: number }> {
    return this.put(new Uint8Array(await readFile(path)));
  }

  async has(sha256: string): Promise<boolean> {
    return this.blobs.has(sha256);
  }

  async size(sha256: string): Promise<number | undefined> {
    return this.blobs.get(sha256)?.byteLength;
  }

  localPath(sha256: string): string {
    throw new Error(`MemoryBlobStore has no local path for ${sha256}`);
  }

  async read(sha256: string): Promise<Uint8Array> {
    const bytes = this.blobs.get(sha256);
    if (bytes === undefined) throw new Error(`blob not found: ${sha256}`);
    return bytes;
  }
}

export class MemoryBlobMetaStore {
  readonly metas = new Map<string, BlobMeta>();

  putBlobMeta = async (meta: BlobMeta): Promise<void> => {
    this.metas.set(meta.sha256, meta);
  };

  getBlobMeta = async (sha256: string): Promise<BlobMeta | undefined> => {
    return this.metas.get(sha256);
  };
}
