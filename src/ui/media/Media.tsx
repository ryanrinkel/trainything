/**
 * Media dispatch (design 7.4) and the pair layout (design 7.3).
 *
 * Single mode renders the one item -- and so do choose and select, whose cards
 * carry one item and put their control underneath. Pair mode labels the two
 * items A and B -- side by side in landscape, stacked in portrait, which is
 * CSS, not a branch -- except on the reviewer's card, where two images are
 * always side by side (`pair-split`).
 *
 * Match renders both sides read-only, which is what the owner's card preview
 * and contested list want; the reviewer's interactive board is its own
 * component (ui/controls/MatchBoard.tsx).
 *
 * Audio gets the browser's own player for the prototype; video too, but it
 * autoplays and loops (Video.tsx). Waveforms and Space-to-play are
 * post-prototype (plan, "After the prototype").
 */
import type { MouseEvent } from 'react';
import type { Mode, ReviewerCard, ReviewerItem } from '../../core/model.js';
import { FileItem } from './File.js';
import { ImageItem } from './Image.js';
import { TextItem } from './Text.js';
import { VideoItem } from './Video.js';

function One({ item, fit = false, inspect = true }: { item: ReviewerItem; fit?: boolean; inspect?: boolean }) {
  switch (item.kind) {
    case 'image':
      return <ImageItem item={item} fit={fit} inspect={inspect} />;
    case 'text':
      return <TextItem item={item} />;
    case 'audio':
      return item.media_url === null ? (
        <FileItem item={item} />
      ) : (
        <div className="av-stage">
          <audio controls preload="metadata" src={item.media_url} />
        </div>
      );
    case 'video':
      return item.media_url === null ? (
        <FileItem item={item} />
      ) : (
        <VideoItem item={{ ...item, media_url: item.media_url }} />
      );
    case 'file':
    default:
      return <FileItem item={item} />;
  }
}

export function Media({
  card,
  mode,
  fit = false,
  onPick,
}: {
  card: ReviewerCard;
  mode: Mode;
  /** the reviewer's card: images fill the box they are given (plan-queue-ui §4.3) */
  fit?: boolean;
  /** pair mode, stacked: tapping an item picks it */
  onPick?: (verdict: 'a' | 'b') => void;
}) {
  if (mode === 'match') {
    const sides: Array<['left' | 'right', string]> = [
      ['left', 'To place'],
      ['right', 'Goes with'],
    ];
    return (
      <div className="match match-static">
        {sides.map(([side, title]) => (
          <div className={`match-col match-col-${side}`} key={side}>
            <h3 className="match-col-title">{title}</h3>
            <ul className="match-list">
              {card.items
                .filter((item) => item.side === side)
                .map((item) => (
                  <li className="match-static-item" key={item.id}>
                    <span className="match-static-ref">{item.ref}</span>
                    <One item={item} />
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </div>
    );
  }

  if (mode === 'pair') {
    const labels = ['A', 'B'];
    const pairItems = card.items.slice(0, 2);
    // The reviewer's card (plan-queue-ui §4.4): two images always sit side by
    // side, portrait included, and the card swipes left = A, right = B. Any
    // other pair stacks, and then each item is itself the button that picks it.
    const split = fit && pairItems.length === 2 && pairItems.every((item) => item.kind === 'image');
    const pickable = onPick !== undefined && !split;
    return (
      <div className={`pair${fit ? ' pair-fit' : ''}${split ? ' pair-split' : ''}${pickable ? ' pair-pickable' : ''}`}>
        {pairItems.map((item, index) => {
          const label = labels[index] ?? String(index + 1);
          return (
            <figure
              className="pair-side"
              key={item.id}
              data-side={label}
              {...(pickable
                ? {
                    role: 'button',
                    tabIndex: -1,
                    'aria-label': `Pick ${label}`,
                    onClick: (event: MouseEvent<HTMLElement>) => {
                      // A player's own controls and a link keep their taps.
                      if ((event.target as HTMLElement).closest('video, audio, a, button')) return;
                      onPick(index === 0 ? 'a' : 'b');
                    },
                  }
                : {})}
            >
              <figcaption className="pair-label">{label}</figcaption>
              <div className="pair-body">
                {/* the whole side is the button here: a tap on its image picks, it does not inspect */}
                <One item={item} fit={fit} inspect={!pickable} />
              </div>
            </figure>
          );
        })}
      </div>
    );
  }

  const item = card.items[0];
  if (!item) return <p className="media-missing">This card has nothing to show.</p>;
  return (
    <div className={`single${fit ? ' single-fit' : ''}`} key={item.id}>
      <One item={item} fit={fit} />
    </div>
  );
}
