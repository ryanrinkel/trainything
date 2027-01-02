/**
 * A ZIP writer, in about a hundred lines and no dependency, for
 * downloading results.json as a zip with blobs/ alongside, as --out writes it.
 *
 * Everything is stored (method 0, no deflate): the payload is PNGs, MP4s and
 * one JSON document, so compressing would burn CPU to save nothing. That also
 * means every size is known before the first byte goes out, so no data
 * descriptors are needed and the archive streams straight through.
 *
 * Memory peak is one entry, not the whole archive: `pull` reads a single
 * blob, emits its local header and bytes, keeps a 46-byte central-directory
 * record, and forgets the bytes. The central directory and the end-of-central
 * -directory record go out after the last entry.
 *
 * Deliberately no Zip64. A results bundle that needs it is not a download;
 * `zipTooLarge` says so and names `trainything results --out` instead.
 */
import { crc32 } from 'node:zlib';

/** One file in the archive. `read` is called once, when its turn comes. */
export interface ZipEntry {
  /** Path inside the archive, e.g. `blobs/<sha>.png`. */
  name: string;
  /** Byte length, known up front so the refusal below happens before streaming. */
  size: number;
  read: () => Promise<Uint8Array>;
}

/** 4 GiB − 1: what a 32-bit size field in the classic format can hold. */
export const ZIP_MAX_BYTES = 0xffff_ffff;
/** The 16-bit entry counter in the end-of-central-directory record. */
export const ZIP_MAX_ENTRIES = 0xffff - 1;

/**
 * The reason this archive cannot be written without Zip64, or undefined when
 * it can. Checked from sizes alone, before anything is read.
 */
export function zipTooLarge(entries: ReadonlyArray<Pick<ZipEntry, 'name' | 'size'>>): string | undefined {
  if (entries.length > ZIP_MAX_ENTRIES) {
    return `too many files for a zip download (${entries.length}); use \`trainything results --out\``;
  }
  let total = 0;
  for (const entry of entries) {
    if (entry.size > ZIP_MAX_BYTES) {
      return `${entry.name} is too large for a zip download (${entry.size} bytes); use \`trainything results --out\``;
    }
    total += entry.size;
    if (total > ZIP_MAX_BYTES) {
      return `the results are too large for a zip download (over ${ZIP_MAX_BYTES} bytes); use \`trainything results --out\``;
    }
  }
  return undefined;
}

const LOCAL_HEADER_SIG = 0x0403_4b50;
const CENTRAL_HEADER_SIG = 0x0201_4b50;
const EOCD_SIG = 0x0605_4b50;
/** 2.0 — the version that defined the stored and deflated methods. */
const VERSION = 20;
/** Bit 11: the name is UTF-8, not CP437. */
const FLAG_UTF8 = 0x0800;
const METHOD_STORED = 0;

/** MS-DOS time and date, the only timestamp the classic format has. */
function dosTime(at: Date): { time: number; date: number } {
  const year = at.getFullYear();
  // The format starts at 1980 and has no way to say "earlier".
  if (year < 1980) return { time: 0, date: (1 << 5) | 1 };
  return {
    time: (at.getHours() << 11) | (at.getMinutes() << 5) | Math.floor(at.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(),
  };
}

interface CentralRecord {
  name: Uint8Array;
  crc: number;
  size: number;
  offset: number;
}

function localHeader(name: Uint8Array, crc: number, size: number, stamp: { time: number; date: number }): Uint8Array {
  const buf = Buffer.alloc(30 + name.byteLength);
  buf.writeUInt32LE(LOCAL_HEADER_SIG, 0);
  buf.writeUInt16LE(VERSION, 4);
  buf.writeUInt16LE(FLAG_UTF8, 6);
  buf.writeUInt16LE(METHOD_STORED, 8);
  buf.writeUInt16LE(stamp.time, 10);
  buf.writeUInt16LE(stamp.date, 12);
  buf.writeUInt32LE(crc >>> 0, 14);
  buf.writeUInt32LE(size, 18); // compressed
  buf.writeUInt32LE(size, 22); // uncompressed
  buf.writeUInt16LE(name.byteLength, 26);
  buf.writeUInt16LE(0, 28); // no extra field
  buf.set(name, 30);
  return new Uint8Array(buf);
}

/** `offset` is where the central directory itself starts: the size of everything already written. */
function centralDirectory(
  records: ReadonlyArray<CentralRecord>,
  stamp: { time: number; date: number },
  offset: number,
): Uint8Array {
  const names = records.reduce((n, r) => n + r.name.byteLength, 0);
  const buf = Buffer.alloc(46 * records.length + names + 22);
  let at = 0;
  for (const record of records) {
    buf.writeUInt32LE(CENTRAL_HEADER_SIG, at);
    buf.writeUInt16LE(VERSION, at + 4); // version made by
    buf.writeUInt16LE(VERSION, at + 6); // version needed
    buf.writeUInt16LE(FLAG_UTF8, at + 8);
    buf.writeUInt16LE(METHOD_STORED, at + 10);
    buf.writeUInt16LE(stamp.time, at + 12);
    buf.writeUInt16LE(stamp.date, at + 14);
    buf.writeUInt32LE(record.crc >>> 0, at + 16);
    buf.writeUInt32LE(record.size, at + 20);
    buf.writeUInt32LE(record.size, at + 24);
    buf.writeUInt16LE(record.name.byteLength, at + 28);
    buf.writeUInt16LE(0, at + 30); // extra
    buf.writeUInt16LE(0, at + 32); // comment
    buf.writeUInt16LE(0, at + 34); // disk number start
    buf.writeUInt16LE(0, at + 36); // internal attributes
    buf.writeUInt32LE(0, at + 38); // external attributes
    buf.writeUInt32LE(record.offset, at + 42);
    buf.set(record.name, at + 46);
    at += 46 + record.name.byteLength;
  }

  const size = at;
  buf.writeUInt32LE(EOCD_SIG, at);
  buf.writeUInt16LE(0, at + 4); // this disk
  buf.writeUInt16LE(0, at + 6); // disk with the central directory
  buf.writeUInt16LE(records.length, at + 8);
  buf.writeUInt16LE(records.length, at + 10);
  buf.writeUInt32LE(size, at + 12);
  buf.writeUInt32LE(offset, at + 16);
  buf.writeUInt16LE(0, at + 20); // no archive comment
  return new Uint8Array(buf);
}

/**
 * The archive, one entry per `pull`. `at` stamps every entry; it defaults to
 * the start of the DOS epoch so the same input produces the same bytes.
 */
export function zipStream(entries: ReadonlyArray<ZipEntry>, opts?: { at?: Date }): ReadableStream<Uint8Array> {
  const stamp = dosTime(opts?.at ?? new Date(1980, 0, 1));
  const records: CentralRecord[] = [];
  let offset = 0;
  let index = 0;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const entry = entries[index];
      if (entry === undefined) {
        controller.enqueue(centralDirectory(records, stamp, offset));
        controller.close();
        return;
      }
      index += 1;

      const name = new Uint8Array(Buffer.from(entry.name, 'utf8'));
      const bytes = await entry.read();
      const crc = crc32(bytes);
      controller.enqueue(localHeader(name, crc, bytes.byteLength, stamp));
      controller.enqueue(bytes);
      records.push({ name, crc, size: bytes.byteLength, offset });
      offset += 30 + name.byteLength + bytes.byteLength;
    },
    // No read-ahead: an entry is read when the consumer asks for it, not when
    // the queue empties. Without this the next entry's read starts early, at
    // a moment that differs between Node versions.
  }, { highWaterMark: 0 });
}
