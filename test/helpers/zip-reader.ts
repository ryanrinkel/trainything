/**
 * ZIP helpers for tests. A minimal reader — enough of the format to check what
 * src/server/zip.ts wrote without trusting the writer's own code: the
 * end-of-central-directory record, the central directory, and the local header
 * each entry points at. It throws on anything it does not understand, so a
 * malformed archive fails the test that reads it rather than quietly returning
 * nothing.
 *
 * Plus the probe for python3, the second reader: one nobody here wrote.
 */
import { execFileSync } from 'node:child_process';

const EOCD_SIG = 0x0605_4b50;
const CENTRAL_SIG = 0x0201_4b50;
const LOCAL_SIG = 0x0403_4b50;
/** The fixed part of the end-of-central-directory record. */
const EOCD_SIZE = 22;

export interface ZipEocd {
  entries: number;
  /** Bytes of central directory. */
  size: number;
  /** Where the central directory starts. */
  offset: number;
}

export interface ZipFileEntry {
  name: string;
  size: number;
  crc: number;
  body: Buffer;
}

export function readEocd(zip: Buffer): ZipEocd {
  if (zip.byteLength < EOCD_SIZE) throw new Error(`not a zip: ${zip.byteLength} bytes`);
  const at = zip.byteLength - EOCD_SIZE;
  if (zip.readUInt32LE(at) !== EOCD_SIG) throw new Error('no end-of-central-directory record at the end');
  if (zip.readUInt16LE(at + 20) !== 0) throw new Error('unexpected archive comment');
  if (zip.readUInt16LE(at + 4) !== 0 || zip.readUInt16LE(at + 6) !== 0) throw new Error('multi-disk archive');
  return {
    entries: zip.readUInt16LE(at + 8),
    size: zip.readUInt32LE(at + 12),
    offset: zip.readUInt32LE(at + 16),
  };
}

/** Every entry, in central-directory order, with the bytes its header claims. */
export function readZipEntries(zip: Buffer): ZipFileEntry[] {
  const eocd = readEocd(zip);
  const out: ZipFileEntry[] = [];
  let at = eocd.offset;

  for (let i = 0; i < eocd.entries; i++) {
    if (zip.readUInt32LE(at) !== CENTRAL_SIG) throw new Error(`no central header for entry ${i}`);
    if (zip.readUInt16LE(at + 10) !== 0) throw new Error(`entry ${i} is not stored`);
    const crc = zip.readUInt32LE(at + 16);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const offset = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');

    // The local header has to agree with the record that points at it, or no
    // reader would find the same bytes we think we wrote.
    if (zip.readUInt32LE(offset) !== LOCAL_SIG) throw new Error(`no local header for ${name}`);
    if (zip.readUInt32LE(offset + 14) !== crc) throw new Error(`crc mismatch for ${name}`);
    if (zip.readUInt32LE(offset + 22) !== size) throw new Error(`size mismatch for ${name}`);
    const localNameLength = zip.readUInt16LE(offset + 26);
    const start = offset + 30 + localNameLength + zip.readUInt16LE(offset + 28);
    if (zip.subarray(offset + 30, offset + 30 + localNameLength).toString('utf8') !== name) {
      throw new Error(`name mismatch for ${name}`);
    }

    out.push({ name, size, crc, body: zip.subarray(start, start + size) });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }

  if (at - eocd.offset !== eocd.size) throw new Error('central directory size does not match its contents');
  return out;
}

/** Is there a python3 with its zipfile module on this machine? */
export function hasPythonZipfile(): boolean {
  try {
    execFileSync('python3', ['-c', 'import zipfile'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
