/**
 * The one number the reviewer sees (design 7.2).
 *
 * A queue can carry a soft per-reviewer target. When it does, the counter reads
 * against the target and the queue total steps back into a small suffix. The
 * target never gates anything -- `next` keeps serving cards -- so past it the
 * count simply keeps climbing (`63 / 50`) and the bar stays full.
 */
import type { ReviewerProgress } from '../core/model.js';

export interface ProgressLabel {
  /** the counter itself: `judged / target`, or `judged / total` without one */
  text: string;
  /** bar fill, 0-100, clamped */
  percent: number;
  /** `of <total>`, shown small after the counter; null when there is no target */
  suffix: string | null;
}

function percentOf(judged: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((judged / denominator) * 100)));
}

export function progressLabel(progress: ReviewerProgress): ProgressLabel {
  const { judged, total, target } = progress;
  // A target of 0 (or less) is no target at all: fall back to the queue total
  // rather than dividing by it.
  if (target === null || target <= 0) {
    return { text: `${judged} / ${total}`, percent: percentOf(judged, total), suffix: null };
  }
  return {
    text: `${judged} / ${target}`,
    percent: percentOf(judged, target),
    suffix: total > 0 ? `of ${total}` : null,
  };
}
