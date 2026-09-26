/**
 * The swipe's numbers and decisions (plan-queue-ui §5.1), as pure functions
 * so they are tested without a browser. `useSwipe.ts` owns the pointer events
 * and the DOM; everything it decides, it decides here.
 */

export const SWIPE = {
  /** a drag starts after this much movement, so a tap stays a tap */
  slopPx: 8,
  /** the card lifts a little vertically, never leaves its lane */
  verticalFollow: 0.25,
  /** degrees of tilt at the commit distance and beyond */
  maxTiltDeg: 12,
  /** commit by distance: this share of the card's width... */
  commitShare: 0.35,
  /** ...but never less than this */
  commitMinPx: 96,
  /** commit by flick: faster than this, in px/ms... */
  flickPxPerMs: 0.6,
  /** ...and at least this far out */
  flickMinPx: 32,
  /** velocity is measured over the last this-many ms of samples */
  velocityWindowMs: 80,
  flyMs: 220,
  springMs: 260,
  fadeMs: 120,
} as const;

export type Direction = -1 | 0 | 1;

/** How far the card has to travel to commit on distance alone. */
export function commitDistance(width: number): number {
  return Math.max(SWIPE.commitMinPx, SWIPE.commitShare * width);
}

/**
 * The first movement past the slop decides who owns the gesture: sideways is
 * a swipe, up or down belongs to the browser (a long text card scrolls). A
 * mouse has no scroll to hand back, so it always drags.
 */
export function lockAxis(dx: number, dy: number, pointerType: string): 'x' | 'y' | null {
  if (Math.hypot(dx, dy) < SWIPE.slopPx) return null;
  if (pointerType !== 'mouse' && Math.abs(dy) > Math.abs(dx)) return 'y';
  return 'x';
}

export interface Sample {
  x: number;
  t: number;
}

/** Horizontal velocity in px/ms over the samples inside the window ending at the last one. */
export function velocity(samples: readonly Sample[]): number {
  const last = samples[samples.length - 1];
  if (last === undefined) return 0;
  let first = last;
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    const s = samples[i];
    if (s === undefined || last.t - s.t > SWIPE.velocityWindowMs) break;
    first = s;
  }
  const dt = last.t - first.t;
  return dt > 0 ? (last.x - first.x) / dt : 0;
}

/**
 * Release: commit left (-1), right (1), or spring back (0). Past the distance
 * it commits whatever the speed; short of it, a flick in the same direction
 * still counts if it went at least `flickMinPx`.
 */
export function decideRelease(dx: number, vx: number, width: number): Direction {
  if (Math.abs(dx) >= commitDistance(width)) return dx < 0 ? -1 : 1;
  if (
    Math.abs(vx) > SWIPE.flickPxPerMs &&
    Math.abs(dx) >= SWIPE.flickMinPx &&
    Math.sign(vx) === Math.sign(dx)
  ) {
    return dx < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Tilt, linear in horizontal distance, reaching the maximum at the commit
 * distance. A card held by its top half pivots at the bottom edge and leans
 * into the throw; held low, it pivots at the top and leans the other way, as
 * a held card would.
 */
export function tiltDeg(dx: number, width: number, grabbedTopHalf: boolean): number {
  const share = Math.max(-1, Math.min(1, dx / commitDistance(width)));
  const deg = share * SWIPE.maxTiltDeg;
  return grabbedTopHalf ? deg : -deg;
}

/** The stamp fades in over the distance to the threshold. */
export function stampOpacity(dx: number, width: number): number {
  return Math.min(1, Math.abs(dx) / commitDistance(width));
}

/** The transform written to the card while it is dragged. */
export function dragTransform(dx: number, dy: number, width: number, grabbedTopHalf: boolean, tilt: boolean): string {
  const r = tilt ? tiltDeg(dx, width, grabbedTopHalf) : 0;
  return `translate(${dx}px, ${dy * SWIPE.verticalFollow}px) rotate(${r}deg)`;
}
