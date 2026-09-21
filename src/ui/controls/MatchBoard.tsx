/**
 * The match board (plan-modes §3): the items to place on the left, the targets
 * on the right, stacked one above the other in portrait.
 *
 * Tap a left item to arm it, tap a right item to pair them, and a numbered
 * badge appears on both — the number is the only thing that says *which* pair,
 * which is why a right item serving three lefts wears three badges. Tapping a
 * placed left item undoes it: at 400 px there is no room for a clear button per
 * row, and undo-by-tapping-again is the gesture the rest of the loop uses.
 *
 * Media renders by kind at a smaller size than a single-item card, and text is
 * clamped to six lines with tap-to-expand, because four lines of dialogue and
 * four names have to share one phone screen.
 */
import { useState } from 'react';
import type { ReviewerItem } from '../../core/model.js';
import { FileItem } from '../media/File.js';
import { ImageItem } from '../media/Image.js';
import { VideoItem } from '../media/Video.js';

function Body({ item }: { item: ReviewerItem }) {
  const [expanded, setExpanded] = useState(false);

  if (item.kind === 'text') {
    const text = item.text ?? '';
    return (
      <p
        className={`match-text${expanded ? ' match-text-open' : ''}`}
        onClick={(event) => {
          // The tap that expands must not also count as placing the item.
          event.stopPropagation();
          setExpanded((v) => !v);
        }}
      >
        {text}
      </p>
    );
  }
  if (item.kind === 'image') return <ImageItem item={item} />;
  if (item.kind === 'audio' && item.media_url !== null) {
    return <audio controls preload="metadata" src={item.media_url} onClick={(e) => e.stopPropagation()} />;
  }
  if (item.kind === 'video' && item.media_url !== null) {
    return <VideoItem item={{ ...item, media_url: item.media_url }} />;
  }
  return <FileItem item={item} />;
}

function Column({
  title,
  items,
  active,
  badgesFor,
  onTap,
  disabled,
  side,
}: {
  title: string;
  items: ReviewerItem[];
  active: string | null;
  badgesFor: (ref: string) => number[];
  onTap: (ref: string) => void;
  disabled: boolean;
  side: 'left' | 'right';
}) {
  return (
    <div className={`match-col match-col-${side}`}>
      <h3 className="match-col-title">{title}</h3>
      <ul className="match-list">
        {items.map((item) => {
          const badges = badgesFor(item.ref);
          const armed = active === item.ref;
          return (
            <li key={item.id}>
              <button
                type="button"
                className={`match-item${armed ? ' match-item-armed' : ''}${badges.length > 0 ? ' match-item-placed' : ''}`}
                onClick={() => onTap(item.ref)}
                disabled={disabled}
                aria-pressed={armed}
                data-ref={item.ref}
              >
                {badges.length > 0 ? (
                  <span className="match-badges">
                    {badges.map((n) => (
                      <span className="match-badge" key={n}>
                        {n}
                      </span>
                    ))}
                  </span>
                ) : null}
                <Body item={item} />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function MatchBoard({
  items,
  active,
  badgesFor,
  onTapLeft,
  onTapRight,
  disabled,
}: {
  items: ReviewerItem[];
  active: string | null;
  badgesFor: (ref: string) => number[];
  onTapLeft: (ref: string) => void;
  onTapRight: (ref: string) => void;
  disabled: boolean;
}) {
  const left = items.filter((i) => i.side === 'left');
  const right = items.filter((i) => i.side === 'right');

  return (
    <div className="match">
      <Column
        title={active === null ? 'Tap one of these' : 'Now tap where it goes'}
        items={left}
        active={active}
        badgesFor={badgesFor}
        onTap={onTapLeft}
        disabled={disabled}
        side="left"
      />
      <Column
        title="Goes with"
        items={right}
        active={null}
        badgesFor={badgesFor}
        onTap={onTapRight}
        disabled={disabled || active === null}
        side="right"
      />
    </div>
  );
}
