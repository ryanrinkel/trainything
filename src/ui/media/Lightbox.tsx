/**
 * The light box (plan-lightbox §3): a tap on an image opens it over the whole
 * screen on a dark backdrop, fitted to the viewport, nothing else visible.
 * Pinch and pan are the browser's own (`touch-action` on the overlay; the
 * viewport meta does not block scaling). It closes on a tap on the backdrop,
 * the ✕ in the corner, Escape, and the phone's back button, and it leaves the
 * card underneath exactly as it was: no verdict, same card.
 *
 * It renders through a portal to `document.body`, out of the card's DOM, so
 * the card's native swipe listeners never see it. React events still bubble
 * through a portal to React ancestors, though, so every click and pointer
 * event stops here -- otherwise a tap inside it would reach the card's own
 * handlers.
 *
 * While one is open `useLightboxOpen()` is true, and the review loop's keys
 * stand down (plan-lightbox §4 step 5), so Escape only closes the light box.
 *
 * The back button: opening pushes one history entry at the same URL, and
 * popping it closes the light box. Closing any other way takes that entry back
 * off with `history.back()`, so no stray entry is left behind. Neither the
 * reviewer's `/r/<token>` nor the dashboard's router reads `history.state`,
 * and the URL never changes, so both see nothing but a no-op popstate.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { pixelScale } from '../fit.js';

// --- "is a light box open" ---------------------------------------------------

let openCount = 0;
const listeners = new Set<() => void>();

function setOpenCount(delta: number): void {
  openCount += delta;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True while a light box is on screen. */
export function useLightboxOpen(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => openCount > 0,
    () => false,
  );
}

// --- the back button -----------------------------------------------------------

const STATE_KEY = 'trainythingLightbox';
/** Our entry is the current one. */
let entryPushed = false;
/** `history.back()` calls whose popstate has not arrived yet. */
let awaitingPop = 0;
/** A light box opened while a back was still in flight: push once it lands. */
let pushWanted = false;
/** Closes the open light box when the back button pops its entry. */
let closeOnBack: (() => void) | null = null;
let listening = false;

function pushEntry(): void {
  window.history.pushState({ [STATE_KEY]: true }, '');
  entryPushed = true;
}

function onPopState(): void {
  if (awaitingPop > 0) {
    // Our own history.back() after a close by other means.
    awaitingPop -= 1;
    if (awaitingPop === 0 && pushWanted) {
      pushWanted = false;
      pushEntry();
    }
    return;
  }
  if (!entryPushed) return;
  entryPushed = false;
  closeOnBack?.();
}

function historyOpen(close: () => void): void {
  if (!listening) {
    window.addEventListener('popstate', onPopState);
    listening = true;
  }
  closeOnBack = close;
  if (awaitingPop > 0) pushWanted = true;
  else pushEntry();
}

function historyClose(): void {
  closeOnBack = null;
  if (pushWanted) {
    pushWanted = false;
    return;
  }
  if (!entryPushed) return; // the back button closed it: the entry is gone already
  entryPushed = false;
  awaitingPop += 1;
  window.history.back();
}

// --- the overlay ---------------------------------------------------------------

interface Size {
  w: number;
  h: number;
}

/** The viewport's room for the image: a margin all round so there is backdrop to tap. */
const MARGIN = 16;

function useViewport(): Size {
  const read = (): Size => ({ w: window.innerWidth, h: window.innerHeight });
  const [size, setSize] = useState(read);
  useEffect(() => {
    const update = (): void => setSize((old) => {
      const next = read();
      return old.w === next.w && old.h === next.h ? old : next;
    });
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return size;
}

const stop = (event: SyntheticEvent): void => event.stopPropagation();

export function Lightbox({
  src,
  alt,
  pixelated,
  natural: knownNatural,
  onClose,
}: {
  src: string;
  alt: string;
  pixelated: boolean;
  /** the image's natural size, if the card already knows it */
  natural: Size | null;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [measured, setMeasured] = useState<Size | null>(null);
  const natural = knownNatural ?? measured;
  const viewport = useViewport();
  const close = useRef(onClose);
  close.current = onClose;

  // Open: count it, take a history entry, hold the page still, take focus.
  // Close: all of it back, and focus returns to whatever had it.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    setOpenCount(1);
    historyOpen(() => close.current());
    closeRef.current?.focus();
    return () => {
      setOpenCount(-1);
      historyClose();
      document.body.style.overflow = overflow;
      if (before !== null && before.isConnected) before.focus();
    };
  }, []);

  // Escape closes; Tab stays on the one control there is.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        close.current();
      } else if (event.key === 'Tab') {
        event.preventDefault();
        closeRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  let style: { width: number; height: number } | { visibility: 'hidden' } = { visibility: 'hidden' };
  if (natural !== null && natural.w > 0 && natural.h > 0) {
    const bw = Math.max(0, viewport.w - 2 * MARGIN);
    const bh = Math.max(0, viewport.h - 2 * MARGIN);
    // Pixel art by the largest whole number that fits, as on the card.
    const k = pixelated ? pixelScale(natural.w, natural.h, bw, bh) : null;
    const scale = k ?? Math.min(bw / natural.w, bh / natural.h);
    if (scale > 0) style = { width: Math.floor(natural.w * scale), height: Math.floor(natural.h * scale) };
  }

  return createPortal(
    <div
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`Image: ${alt}`}
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) close.current();
      }}
      onPointerDown={stop}
      onPointerUp={stop}
      onPointerMove={stop}
      onPointerCancel={stop}
      onMouseDown={stop}
      onMouseUp={stop}
      onTouchStart={stop}
      onTouchEnd={stop}
      onKeyDown={stop}
    >
      <img
        className={`lightbox-img${pixelated ? ' pixelated' : ''}`}
        src={src}
        alt={alt}
        draggable={false}
        style={style}
        onLoad={(event) => {
          const img = event.currentTarget;
          if (img.naturalWidth > 0) setMeasured({ w: img.naturalWidth, h: img.naturalHeight });
        }}
      />
      <button
        ref={closeRef}
        type="button"
        className="lightbox-close"
        aria-label="Close"
        title="Close (Esc)"
        onClick={(event) => {
          event.stopPropagation();
          close.current();
        }}
      >
        ✕
      </button>
    </div>,
    document.body,
  );
}
