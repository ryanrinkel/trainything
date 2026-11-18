/**
 * Image item (design 7.4): fit the viewport, preserve aspect, tap to inspect.
 *
 * Pixel-art mode turns on by itself for small sprites (natural width <= 256)
 * or when the caller set `meta.pixel_art`, because scaling those smooth is the
 * one rendering choice that actually changes a verdict. `meta.pixel_art:
 * false` turns it off for a small image that is not pixel art.
 *
 * `fit` is the reviewer's card (plan-queue-ui §4.3): the image fills the box
 * it is given, up as well as down, over a checkerboard that shows
 * transparency. Pixel art scales by the largest whole number that fits so no
 * pixel is blurred or uneven. Without `fit` (the owner's pages, the match
 * board) the image keeps its old, natural-size-or-smaller rules.
 *
 * A tap opens the image full screen in the light box (Lightbox.tsx,
 * plan-lightbox). `inspect={false}` turns that off where the tap already
 * means something else: a stacked pair, where the whole side is the button
 * that picks it, and a match line, which a tap places.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import type { ReviewerItem } from '../../core/model.js';
import { isPixelArt, pixelScale } from '../fit.js';
import { Lightbox } from './Lightbox.js';

interface Size {
  w: number;
  h: number;
}

const INSPECT_TITLE = 'Tap to inspect';

export function ImageItem({ item, fit = false, inspect = true }: { item: ReviewerItem; fit?: boolean; inspect?: boolean }) {
  const [open, setOpen] = useState(false);
  const pixelated = isPixelArt(item.width, item.meta);

  if (item.media_url === null) {
    return <p className="media-missing">This image is missing.</p>;
  }

  if (fit) return <FittedImage item={item} src={item.media_url} pixelated={pixelated} inspect={inspect} />;

  return (
    <div
      className={`image-stage${inspect ? ' inspectable' : ''}`}
      {...(inspect ? { onClick: () => setOpen(true), title: INSPECT_TITLE } : {})}
    >
      <img
        className={pixelated ? 'pixelated' : undefined}
        src={item.media_url}
        alt={item.ref}
        draggable={false}
      />
      {open ? (
        <Lightbox
          src={item.media_url}
          alt={item.ref}
          pixelated={pixelated}
          natural={naturalOf(item)}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}

function naturalOf(item: ReviewerItem): Size | null {
  return item.width !== null && item.height !== null && item.width > 0 && item.height > 0
    ? { w: item.width, h: item.height }
    : null;
}

function FittedImage({
  item,
  src,
  pixelated,
  inspect,
}: {
  item: ReviewerItem;
  src: string;
  pixelated: boolean;
  inspect: boolean;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Size | null>(null);
  const [natural, setNatural] = useState<Size | null>(() => naturalOf(item));
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const el = boxRef.current;
    if (el === null) return;
    const measure = (): void => {
      // The box's content area: the image never touches the edge.
      const w = el.clientWidth;
      const h = el.clientHeight;
      setBox((old) => (old !== null && old.w === w && old.h === h ? old : { w, h }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  let size: Size | null = null;
  if (box !== null && natural !== null) {
    // Leave a little air inside the card's image box.
    const bw = Math.max(0, box.w - 8);
    const bh = Math.max(0, box.h - 8);
    const k = pixelated ? pixelScale(natural.w, natural.h, bw, bh) : null;
    const scale = k ?? Math.min(bw / natural.w, bh / natural.h);
    if (scale > 0) size = { w: Math.floor(natural.w * scale), h: Math.floor(natural.h * scale) };
  }

  return (
    <div
      ref={boxRef}
      className={`fit-stage${inspect ? ' inspectable' : ''}`}
      {...(inspect ? { onClick: () => setOpen(true), title: INSPECT_TITLE } : {})}
    >
      <img
        className={pixelated ? 'pixelated' : undefined}
        src={src}
        alt={item.ref}
        draggable={false}
        style={size === null ? { visibility: natural === null ? 'hidden' : 'visible' } : { width: size.w, height: size.h }}
        onLoad={(event) => {
          const img = event.currentTarget;
          if (natural === null && img.naturalWidth > 0) setNatural({ w: img.naturalWidth, h: img.naturalHeight });
        }}
      />
      {open ? <Lightbox src={src} alt={item.ref} pixelated={pixelated} natural={natural} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}
