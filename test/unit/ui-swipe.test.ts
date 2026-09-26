import { describe, expect, it } from 'vitest';
import { pixelScale, isPixelArt } from '../../src/ui/fit.js';
import {
  SWIPE,
  commitDistance,
  decideRelease,
  lockAxis,
  stampOpacity,
  tiltDeg,
  velocity,
} from '../../src/ui/swipe.js';

describe('commitDistance', () => {
  it('is 35% of the width', () => {
    expect(commitDistance(400)).toBe(140);
  });
  it('never drops under 96 px', () => {
    expect(commitDistance(200)).toBe(96);
    expect(commitDistance(274)).toBe(96);
    expect(commitDistance(275)).toBeCloseTo(96.25);
  });
});

describe('lockAxis', () => {
  it('waits out the 8 px slop', () => {
    expect(lockAxis(5, 5, 'touch')).toBeNull();
    expect(lockAxis(7.9, 0, 'mouse')).toBeNull();
    expect(lockAxis(8, 0, 'touch')).toBe('x');
  });
  it('hands vertical intent to the browser on touch and pen', () => {
    expect(lockAxis(3, -9, 'touch')).toBe('y');
    expect(lockAxis(-6, 8, 'pen')).toBe('y');
  });
  it('takes a diagonal that is more sideways than not', () => {
    expect(lockAxis(7, -6, 'touch')).toBe('x');
  });
  it('always drags with a mouse', () => {
    expect(lockAxis(0, 12, 'mouse')).toBe('x');
  });
});

describe('velocity', () => {
  it('is zero with fewer than two samples', () => {
    expect(velocity([])).toBe(0);
    expect(velocity([{ x: 10, t: 5 }])).toBe(0);
  });
  it('measures only the last 80 ms', () => {
    const samples = [
      { x: 0, t: 0 },
      { x: 0, t: 100 }, // a long pause, outside the window
      { x: 40, t: 140 },
      { x: 80, t: 180 },
    ];
    expect(velocity(samples)).toBe(1);
  });
  it('is signed', () => {
    expect(velocity([{ x: 100, t: 0 }, { x: 50, t: 50 }])).toBe(-1);
  });
});

describe('decideRelease', () => {
  const width = 358; // a 390 px phone less the gutters -> 125.3 px to commit

  it('commits by distance at the threshold, whatever the speed', () => {
    expect(decideRelease(commitDistance(width), 0, width)).toBe(1);
    expect(decideRelease(-commitDistance(width), 0, width)).toBe(-1);
    expect(decideRelease(commitDistance(width) - 0.5, 0, width)).toBe(0);
  });

  it('commits a short fast flick', () => {
    expect(decideRelease(40, 0.61, width)).toBe(1);
    expect(decideRelease(-40, -0.9, width)).toBe(-1);
  });

  it('does not commit a flick at exactly the speed limit', () => {
    expect(decideRelease(40, SWIPE.flickPxPerMs, width)).toBe(0);
  });

  it('needs a flick to go at least 32 px', () => {
    expect(decideRelease(31, 2, width)).toBe(0);
    expect(decideRelease(32, 2, width)).toBe(1);
  });

  it('ignores a flick against the direction of travel', () => {
    expect(decideRelease(60, -1.2, width)).toBe(0);
  });

  it('springs back from a short slow drag', () => {
    expect(decideRelease(90, 0.2, width)).toBe(0);
  });
});

describe('tilt and stamp', () => {
  it('reaches 12 degrees at the commit distance and stops there', () => {
    expect(tiltDeg(commitDistance(400), 400, true)).toBeCloseTo(12);
    expect(tiltDeg(1000, 400, true)).toBeCloseTo(12);
    expect(tiltDeg(-70, 400, true)).toBeCloseTo(-6);
  });
  it('leans the other way when held low', () => {
    expect(tiltDeg(70, 400, false)).toBeCloseTo(-6);
  });
  it('fades the stamp in over the distance to the threshold', () => {
    expect(stampOpacity(0, 400)).toBe(0);
    expect(stampOpacity(-70, 400)).toBeCloseTo(0.5);
    expect(stampOpacity(500, 400)).toBe(1);
  });
});

describe('pixelScale', () => {
  it('takes the largest whole number that fits', () => {
    expect(pixelScale(64, 64, 340, 400)).toBe(5);
    expect(pixelScale(64, 32, 340, 100)).toBe(3);
  });
  it('is 1 when the image just fits', () => {
    expect(pixelScale(200, 200, 399, 399)).toBe(1);
  });
  it('is null when the image is larger than the box, or a size is unknown', () => {
    expect(pixelScale(500, 500, 340, 340)).toBeNull();
    expect(pixelScale(0, 64, 340, 340)).toBeNull();
    expect(pixelScale(64, 64, 0, 340)).toBeNull();
  });
});

describe('isPixelArt', () => {
  it('turns on for small images and the meta flag, off for an explicit false', () => {
    expect(isPixelArt(64, {})).toBe(true);
    expect(isPixelArt(1024, {})).toBe(false);
    expect(isPixelArt(1024, { pixel_art: true })).toBe(true);
    expect(isPixelArt(64, { pixel_art: false })).toBe(false);
    expect(isPixelArt(null, {})).toBe(false);
  });
});
