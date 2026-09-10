/**
 * The reviewer counter is the one place the soft target changes what a number
 * means, so its arithmetic is pinned here: with no target it is the queue, with
 * a target it is the goal, and past the goal it keeps counting without ever
 * running over 100%.
 */
import { describe, expect, it } from 'vitest';
import type { ReviewerProgress } from '../../src/core/model.js';
import { progressLabel } from '../../src/ui/progress.js';

function progress(judged: number, total: number, target: number | null): ReviewerProgress {
  return { judged, total, target };
}

describe('progressLabel', () => {
  it('counts against the queue total when there is no target', () => {
    expect(progressLabel(progress(12, 1288, null))).toEqual({
      text: '12 / 1288',
      percent: 1,
      suffix: null,
    });
  });

  it('counts against the target and keeps the queue total as a suffix', () => {
    expect(progressLabel(progress(12, 1288, 50))).toEqual({
      text: '12 / 50',
      percent: 24,
      suffix: 'of 1288',
    });
  });

  it('fills the bar exactly at the target', () => {
    expect(progressLabel(progress(50, 1288, 50))).toEqual({
      text: '50 / 50',
      percent: 100,
      suffix: 'of 1288',
    });
  });

  it('keeps counting past the target with the bar clamped full', () => {
    expect(progressLabel(progress(63, 1288, 50))).toEqual({
      text: '63 / 50',
      percent: 100,
      suffix: 'of 1288',
    });
  });

  it('shows nothing yet at zero judged', () => {
    expect(progressLabel(progress(0, 1288, 50))).toEqual({
      text: '0 / 50',
      percent: 0,
      suffix: 'of 1288',
    });
  });

  it('never divides by an empty queue', () => {
    expect(progressLabel(progress(0, 0, null))).toEqual({ text: '0 / 0', percent: 0, suffix: null });
  });

  it('drops the suffix when the queue total is not known yet', () => {
    expect(progressLabel(progress(3, 0, 50))).toEqual({
      text: '3 / 50',
      percent: 6,
      suffix: null,
    });
  });

  it('treats a zero or negative target as no target', () => {
    expect(progressLabel(progress(4, 20, 0))).toEqual({ text: '4 / 20', percent: 20, suffix: null });
    expect(progressLabel(progress(4, 20, -5))).toEqual({
      text: '4 / 20',
      percent: 20,
      suffix: null,
    });
  });
});
