/**
 * Text item (design 7.4): ~18px, pre-wrap, 65ch, scrolls when long.
 * Serif reads better for prose (the RP case is dialogue lines); monospace when
 * the caller asked for it.
 */
import type { ReviewerItem } from '../../core/model.js';

export function TextItem({ item }: { item: ReviewerItem }) {
  const text = item.text ?? '';
  const mono = item.meta['monospace'] === true;
  return (
    <div className="text-stage">
      <div className={`text-body${mono ? ' mono' : ''}`}>{text}</div>
      <div className="text-count">{text.length.toLocaleString()} characters</div>
    </div>
  );
}
