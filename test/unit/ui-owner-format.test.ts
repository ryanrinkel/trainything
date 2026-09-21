/**
 * The dashboard's formatters (plan §12 D1). Three of them decide what the
 * owner believes: how long ago something happened, how big a number is, and
 * how a deadline survives the trip through a `datetime-local` input and back.
 * The last one is the only place a time zone can quietly move an instant, so
 * it is pinned as a round trip rather than as a string.
 */
import { describe, expect, it } from 'vitest';
import {
  duration,
  fromLocalInput,
  groupDigits,
  percent,
  relativeTime,
  shortDate,
  toLocalInput,
} from '../../src/ui/owner/format.js';

const NOW = Date.parse('2026-09-20T12:00:00Z');

function ago(seconds: number): string {
  return new Date(NOW - seconds * 1000).toISOString();
}

describe('groupDigits', () => {
  it('groups thousands', () => {
    expect(groupDigits(1288)).toBe('1,288');
    expect(groupDigits(999)).toBe('999');
    expect(groupDigits(1000000)).toBe('1,000,000');
  });

  it('survives zero and nonsense', () => {
    expect(groupDigits(0)).toBe('0');
    expect(groupDigits(Number.NaN)).toBe('0');
  });
});

describe('relativeTime', () => {
  it('has a placeholder for nobody yet', () => {
    expect(relativeTime(null, NOW)).toBe('—');
    expect(relativeTime('not a date', NOW)).toBe('—');
  });

  it('calls the last few seconds just now', () => {
    expect(relativeTime(ago(2), NOW)).toBe('just now');
    expect(relativeTime(ago(44), NOW)).toBe('just now');
  });

  it('counts minutes, then hours, then days', () => {
    expect(relativeTime(ago(180), NOW)).toBe('3 min ago');
    expect(relativeTime(ago(3 * 3600), NOW)).toBe('3 h ago');
    expect(relativeTime(ago(5 * 86400), NOW)).toBe('5 d ago');
  });

  it('never rounds down to zero minutes', () => {
    expect(relativeTime(ago(50), NOW)).toBe('1 min ago');
  });

  it('gives a date once a month has passed', () => {
    expect(relativeTime('2026-01-04T09:00:00Z', NOW)).toBe(shortDate('2026-01-04T09:00:00Z'));
  });

  it('treats a clock that runs ahead as now', () => {
    expect(relativeTime(new Date(NOW + 60_000).toISOString(), NOW)).toBe('just now');
  });
});

describe('duration', () => {
  it('reads milliseconds under a second and seconds above it', () => {
    expect(duration(820)).toBe('820 ms');
    expect(duration(1200)).toBe('1.2 s');
    expect(duration(42_000)).toBe('42 s');
    expect(duration(125_000)).toBe('2 min 5 s');
  });

  it('has a placeholder when the reviewer client sent no timing', () => {
    expect(duration(null)).toBe('—');
  });
});

describe('percent', () => {
  it('never divides by an empty queue and never runs over', () => {
    expect(percent(0, 0)).toBe(0);
    expect(percent(3, 4)).toBe(75);
    expect(percent(9, 4)).toBe(100);
  });
});

describe('the deadline round trip', () => {
  it('puts an instant into the input and gets the same instant back', () => {
    const iso = '2026-12-01T09:30:00Z';
    const local = toLocalInput(iso);
    const back = fromLocalInput(local);
    expect(back).not.toBeNull();
    expect(Date.parse(back as string)).toBe(Date.parse(iso));
  });

  it('carries an explicit offset, which the API schema requires', () => {
    const back = fromLocalInput(toLocalInput('2026-12-01T09:30:00Z'));
    expect(back).toMatch(/[+-]\d{2}:\d{2}$/);
  });

  it('treats blank as no deadline in both directions', () => {
    expect(toLocalInput(null)).toBe('');
    expect(fromLocalInput('')).toBeNull();
    expect(fromLocalInput('   ')).toBeNull();
  });
});
