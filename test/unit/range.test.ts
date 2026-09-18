import { describe, expect, it } from 'vitest';
import { parseRange } from '../../src/server/range.js';

describe('parseRange', () => {
  const size = 1000;

  it('returns undefined when there is no header, so the caller sends 200', () => {
    expect(parseRange(undefined, size)).toBeUndefined();
  });

  it('parses start-end, clamping the end to the blob', () => {
    expect(parseRange('bytes=0-1', size)).toEqual({ start: 0, end: 1 });
    expect(parseRange('bytes=100-199', size)).toEqual({ start: 100, end: 199 });
    expect(parseRange('bytes=900-5000', size)).toEqual({ start: 900, end: 999 });
    expect(parseRange(' bytes=0-0 ', size)).toEqual({ start: 0, end: 0 });
  });

  it('parses an open end as "to the end"', () => {
    expect(parseRange('bytes=250-', size)).toEqual({ start: 250, end: 999 });
    expect(parseRange('bytes=0-', size)).toEqual({ start: 0, end: 999 });
  });

  it('parses a suffix range as the last N bytes', () => {
    expect(parseRange('bytes=-100', size)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=-5000', size)).toEqual({ start: 0, end: 999 });
  });

  it('is unsatisfiable when the start is past the end, or the suffix is empty', () => {
    expect(parseRange('bytes=1000-', size)).toBe('unsatisfiable');
    expect(parseRange('bytes=1000-1010', size)).toBe('unsatisfiable');
    expect(parseRange('bytes=-0', size)).toBe('unsatisfiable');
    expect(parseRange('bytes=-10', 0)).toBe('unsatisfiable');
  });

  it('ignores what it does not understand (multi-range, other units, garbage, inverted)', () => {
    expect(parseRange('bytes=0-1,5-6', size)).toBeUndefined();
    expect(parseRange('items=0-1', size)).toBeUndefined();
    expect(parseRange('bytes=-', size)).toBeUndefined();
    expect(parseRange('bytes=', size)).toBeUndefined();
    expect(parseRange('bytes=10-5', size)).toBeUndefined();
    expect(parseRange('nonsense', size)).toBeUndefined();
  });
});
