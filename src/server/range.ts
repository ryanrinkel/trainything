/**
 * HTTP Range parsing for the media route (RFC 9110 §14). Video needs it:
 * Safari refuses to play without a 206 answer to its `bytes=0-1` probe, and
 * seeking in every browser is a Range request for the new offset.
 *
 * Single ranges only. A multi-range or malformed header is *ignored* (the
 * server may, per spec) and the caller sends the whole body with 200; a
 * well-formed range that lies outside the blob is `unsatisfiable` → 416.
 */
export type ByteRange = { start: number; end: number };

const SINGLE_RANGE = /^bytes=(\d*)-(\d*)$/;

export function parseRange(header: string | undefined, size: number): ByteRange | 'unsatisfiable' | undefined {
  if (header === undefined) return undefined;
  const m = SINGLE_RANGE.exec(header.trim());
  if (m === null) return undefined;
  const [, first, last] = m;
  if (first === '' && last === '') return undefined;

  // `bytes=-N`: the last N bytes.
  if (first === '') {
    const suffix = Number(last);
    if (suffix === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number(first);
  if (start >= size) return 'unsatisfiable';
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  if (end < start) return undefined;
  return { start, end };
}
