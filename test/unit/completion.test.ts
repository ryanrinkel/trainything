import { describe, expect, it } from 'vitest';
import { completionState } from '../../src/core/completion.js';
import type { Completion, QueueStatus } from '../../src/core/model.js';

const NOW = new Date('2026-09-09T12:00:00.000Z');
const PAST = '2026-09-09T11:00:00.000Z';
const FUTURE = '2026-09-10T09:00:00.000Z';

const queue = (status: QueueStatus, completion: Completion = {}) => ({ status, completion });
const counts = (cards: number, min_per_card: number) => ({ cards, min_per_card });

describe('completionState', () => {
  it('open queue with no thresholds is not done', () => {
    expect(completionState(queue('open'), counts(10, 3), NOW)).toEqual({ done: false, reason: null });
  });

  it('closed', () => {
    expect(completionState(queue('closed'), counts(10, 0), NOW)).toEqual({ done: true, reason: 'closed' });
  });

  it('deadline in the past', () => {
    expect(completionState(queue('open', { deadline: PAST }), counts(10, 0), NOW)).toEqual({
      done: true,
      reason: 'deadline',
    });
  });

  it('deadline exactly now counts as passed', () => {
    expect(completionState(queue('open', { deadline: NOW.toISOString() }), counts(10, 0), NOW).reason).toBe('deadline');
  });

  it('deadline in the future is not done', () => {
    expect(completionState(queue('open', { deadline: FUTURE }), counts(10, 0), NOW)).toEqual({
      done: false,
      reason: null,
    });
  });

  it('min_reviews met on every card', () => {
    expect(completionState(queue('open', { min_reviews_per_card: 2 }), counts(10, 2), NOW)).toEqual({
      done: true,
      reason: 'min_reviews',
    });
  });

  it('min_reviews not met on the thinnest card', () => {
    expect(completionState(queue('open', { min_reviews_per_card: 3 }), counts(10, 2), NOW)).toEqual({
      done: false,
      reason: null,
    });
  });

  it('zero cards never satisfies min_reviews', () => {
    expect(completionState(queue('open', { min_reviews_per_card: 2 }), counts(0, 0), NOW)).toEqual({
      done: false,
      reason: null,
    });
  });

  it('closed beats deadline beats min_reviews', () => {
    const all: Completion = { min_reviews_per_card: 1, deadline: PAST };
    expect(completionState(queue('closed', all), counts(10, 5), NOW).reason).toBe('closed');
    expect(completionState(queue('open', all), counts(10, 5), NOW).reason).toBe('deadline');
    expect(
      completionState(queue('open', { min_reviews_per_card: 1, deadline: FUTURE }), counts(10, 5), NOW).reason,
    ).toBe('min_reviews');
  });

  it('an unparseable deadline is ignored rather than fatal', () => {
    expect(completionState(queue('open', { deadline: 'not a date' }), counts(10, 0), NOW)).toEqual({
      done: false,
      reason: null,
    });
  });
});
