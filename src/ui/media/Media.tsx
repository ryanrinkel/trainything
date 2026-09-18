/**
 * Media dispatch (design 7.4) and the pair layout (design 7.3).
 *
 * Single mode renders the one item. Pair mode labels the two items A and B --
 * side by side in landscape, stacked in portrait, which is CSS, not a branch.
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
