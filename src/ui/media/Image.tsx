/**
 * Image item (design 7.4): fit the viewport, preserve aspect, tap to zoom.
 *
 * Pixel-art mode turns on by itself for small sprites (natural width <= 256)
 * or when the caller set `meta.pixel_art`, because scaling those smooth is the
 * one rendering choice that actually changes a verdict.
 */
import { useState } from 'react';
import type { ReviewerItem } from '../../core/model.js';

export function ImageItem({ item }: { item: ReviewerItem }) {
  const [zoomed, setZoomed] = useState(false);

  const pixelated =
    (item.width !== null && item.width <= 256) || item.meta['pixel_art'] === true;

  if (item.media_url === null) {
    return <p className="media-missing">This image is missing.</p>;
  }

  return (
    <div
      className={`image-stage${zoomed ? ' zoomed' : ''}`}
      onClick={() => setZoomed((z) => !z)}
      title={zoomed ? 'Tap to zoom out' : 'Tap to zoom'}
    >
      <img
        className={pixelated ? 'pixelated' : undefined}
        src={item.media_url}
        alt={item.ref}
        draggable={false}
      />
    </div>
  );
}
