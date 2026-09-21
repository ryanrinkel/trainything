/**
 * Media dispatch (design 7.4) and the pair layout (design 7.3).
 *
 * Single mode renders the one item -- and so do choose and select, whose cards
 * carry one item and put their control underneath. Pair mode labels the two
 * items A and B -- side by side in landscape, stacked in portrait, which is
 * CSS, not a branch.
 *
 * Match renders both sides read-only, which is what the owner's card preview
 * and contested list want; the reviewer's interactive board is its own
 * component (ui/controls/MatchBoard.tsx).
 *
 * Audio gets the browser's own player for the prototype; video too, but it
 * autoplays and loops (Video.tsx). Waveforms and Space-to-play are
 * post-prototype (plan, "After the prototype").
 */
import type { Mode, ReviewerCard, ReviewerItem } from '../../core/model.js';
import { FileItem } from './File.js';
import { ImageItem } from './Image.js';
import { TextItem } from './Text.js';
import { VideoItem } from './Video.js';

function One({ item }: { item: ReviewerItem }) {
  switch (item.kind) {
    case 'image':
      return <ImageItem item={item} />;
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

export function Media({ card, mode }: { card: ReviewerCard; mode: Mode }) {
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
    return (
      <div className="pair">
        {card.items.slice(0, 2).map((item, index) => (
          <figure className="pair-side" key={item.id}>
            <figcaption className="pair-label">{labels[index] ?? String(index + 1)}</figcaption>
            <div className="pair-body">
              <One item={item} />
            </div>
          </figure>
        ))}
      </div>
    );
  }

  const item = card.items[0];
  if (!item) return <p className="media-missing">This card has nothing to show.</p>;
  return (
    <div className="single" key={item.id}>
      <One item={item} />
    </div>
  );
}
