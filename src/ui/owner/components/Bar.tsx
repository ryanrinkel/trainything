/**
 * The thin progress bar (plan §12 D1). Same tokens as the reviewer's counter,
 * so the two surfaces read as one product; the number beside it is the fact,
 * the bar is the glance.
 */
import { percent } from '../format.js';

export function Bar({ part, whole, label }: { part: number; whole: number; label?: string }) {
  const value = percent(part, whole);
  return (
    <div
      className="o-bar"
      role="progressbar"
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label ?? 'progress'}
    >
      <div className="o-bar-fill" style={{ width: `${value}%` }} />
    </div>
  );
}
