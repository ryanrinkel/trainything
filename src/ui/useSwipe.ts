/**
 * The swipe (plan-queue-ui §5): one pointer-event handler for touch, pen and
 * mouse, hand-rolled (design 9: no gesture library).
 *
 *   idle -> pressed -> dragging -> (committed | spring back) -> idle
 *
 * The card follows the pointer 1:1 sideways and a quarter vertically, tilts,
 * and fades in the stamp for the side it is heading to. Every transform is
 * written straight to the element's style, never through React state, so a
 * drag costs no renders. On release `decideRelease` says commit or not; a
 * commit is handed to `onCommit`, which answers whether the verdict was taken
 * (the flow may be busy) -- if not, the card springs back.
 *
 * What never starts a drag (§5.4): the controls inside the card (players,
 * links, buttons), a zoomed image, a secondary mouse button, and a touch whose
 * first 8 px are more vertical than sideways -- that one belongs to the
 * browser, which scrolls long text (`touch-action: pan-y` on the card).
 */
import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import {
  SWIPE,
  commitDistance,
  decideRelease,
  dragTransform,
  lockAxis,
  stampOpacity,
  velocity,
} from './swipe.js';
import type { Sample } from './swipe.js';

export interface SwipeOptions {
  enabled: boolean;
  /** -1 left, 1 right. Return false if the verdict was not taken. */
  onCommit: (direction: -1 | 1) => boolean;
  /** the first real drag (cancels the first-card nudge) */
  onStart?: () => void;
}

const NO_DRAG = 'button, a, input, textarea, select, video, audio, [data-no-swipe], .zoomed';

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Stamps are the card's children marked `data-stamp="-1"` (left) and `data-stamp="1"` (right). */
export function setStamps(el: HTMLElement, dx: number, opacity: number, transition = false): void {
  el.querySelectorAll<HTMLElement>('[data-stamp]').forEach((stamp) => {
    const side = stamp.dataset['stamp'] === '1' ? 1 : -1;
    stamp.style.transition = transition ? 'opacity 200ms ease' : 'none';
    stamp.style.opacity = String(Math.sign(dx) === side ? opacity : 0);
  });
}

/** Put the card back in the middle with a slight overshoot: "not yet" is a choice, not a glitch. */
export function springBack(el: HTMLElement): void {
  el.classList.remove('dragging');
  el.style.transition = prefersReducedMotion()
    ? 'transform 120ms ease-out'
    : `transform ${SWIPE.springMs}ms cubic-bezier(0.2, 0.9, 0.3, 1.25)`;
  el.style.transform = '';
  setStamps(el, 0, 0, true);
}

export function useSwipe(ref: RefObject<HTMLElement | null>, options: SwipeOptions): void {
  const opts = useRef(options);
  opts.current = options;

  useEffect(() => {
    const el = ref.current;
    if (el === null) return;

    interface Press {
      id: number;
      x: number;
      y: number;
      type: string;
      topHalf: boolean;
      dragging: boolean;
      crossed: boolean;
      samples: Sample[];
    }
    let press: Press | null = null;
    let swallowClick = false;

    const onDown = (event: PointerEvent): void => {
      if (!opts.current.enabled || press !== null) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(NO_DRAG)) return;
      const rect = el.getBoundingClientRect();
      press = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        type: event.pointerType,
        topHalf: event.clientY - rect.top < rect.height / 2,
        dragging: false,
        crossed: false,
        samples: [{ x: event.clientX, t: event.timeStamp }],
      };
    };

    const onMove = (event: PointerEvent): void => {
      if (press === null || event.pointerId !== press.id) return;
      const dx = event.clientX - press.x;
      const dy = event.clientY - press.y;
      if (!press.dragging) {
        const axis = lockAxis(dx, dy, press.type);
        if (axis === null) return;
        if (axis === 'y') {
          press = null;
          return;
        }
        press.dragging = true;
        try {
          el.setPointerCapture(press.id);
        } catch {
          // The pointer is already gone; the up/cancel handler tidies up.
        }
        el.classList.add('dragging');
        el.style.transition = 'none';
        opts.current.onStart?.();
      }
      // A mouse drag would otherwise select the text it crosses.
      event.preventDefault();
      press.samples.push({ x: event.clientX, t: event.timeStamp });
      if (press.samples.length > 12) press.samples.shift();

      const width = el.offsetWidth;
      el.style.transformOrigin = press.topHalf ? '50% 100%' : '50% 0%';
      el.style.transform = dragTransform(dx, dy, width, press.topHalf, !prefersReducedMotion());
      setStamps(el, dx, stampOpacity(dx, width));

      const over = Math.abs(dx) >= commitDistance(width);
      if (over && !press.crossed && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try {
          navigator.vibrate(10);
        } catch {
          // Not allowed here (iOS has no vibrate at all): the stamp is the cue.
        }
      }
      press.crossed = over;
    };

    const onUp = (event: PointerEvent): void => {
      if (press === null || event.pointerId !== press.id) return;
      const done = press;
      press = null;
      if (!done.dragging) return;
      swallowClick = true;
      el.classList.remove('dragging');
      // A release where the last move was adds nothing but time: the speed
      // is the speed the pointer was moving at when it let go.
      const last = done.samples[done.samples.length - 1];
      if (last === undefined || last.x !== event.clientX) done.samples.push({ x: event.clientX, t: event.timeStamp });
      const dx = event.clientX - done.x;
      const vx = velocity(done.samples);
      const direction = decideRelease(dx, vx, el.offsetWidth);
      // Read by the gesture gate (test/ui/gate-u3.mjs): distance, speed, decision.
      el.dataset['release'] = `${Math.round(dx)} ${vx.toFixed(2)} ${direction}`;
      if (direction === 0 || !opts.current.onCommit(direction)) springBack(el);
    };

    const onCancel = (event: PointerEvent): void => {
      if (press === null || event.pointerId !== press.id) return;
      const was = press;
      press = null;
      if (was.dragging) springBack(el);
    };

    // The click that ends a mouse drag must not also zoom the image under it.
    const onClick = (event: MouseEvent): void => {
      if (!swallowClick) return;
      swallowClick = false;
      event.stopPropagation();
      event.preventDefault();
    };
    const onDownReset = (): void => {
      swallowClick = false;
    };

    el.addEventListener('pointerdown', onDownReset, true);
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onCancel);
    el.addEventListener('click', onClick, true);
    return () => {
      el.removeEventListener('pointerdown', onDownReset, true);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onCancel);
      el.removeEventListener('click', onClick, true);
    };
  }, [ref]);
}
