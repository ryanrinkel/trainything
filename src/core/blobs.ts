/**
 * BlobStore: content-addressed bytes (design §8.7, §11.2).
 * Local: ~/.trainything/blobs/<sha256>. Hosted later: S3/R2.
 */
export interface BlobStore {
  /** Stores bytes, deduplicating by sha256. Returns the digest and size. */
  put(data: Uint8Array): Promise<{ sha256: string; bytes: number }>;
  /** Copies a local file into the store without reading it all into memory. */
  putFile(path: string): Promise<{ sha256: string; bytes: number }>;
  has(sha256: string): Promise<boolean>;
  /** Byte length, or undefined when absent. */
  size(sha256: string): Promise<number | undefined>;
  /** Absolute local path for the blob (local mode only). Throws if unsupported. */
  localPath(sha256: string): string;
  /** Whole blob as bytes. Fine for prototype media sizes; streaming comes with Range support. */
  read(sha256: string): Promise<Uint8Array>;
}
