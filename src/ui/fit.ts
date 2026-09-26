/**
 * Image fitting in the reviewer's card (plan-queue-ui §4.3).
 *
 * Pixel art scales by the largest whole number that fits, so every source
 * pixel becomes the same k x k block: a 64 px sprite in a 340 px box shows at
 * 320 px, never at a blurred or uneven 340. Returns null when the image is
 * already bigger than the box, where the caller falls back to plain
 * contain-fitting (a downscale cannot be whole-number anyway).
 */
export function pixelScale(
  naturalWidth: number,
  naturalHeight: number,
  boxWidth: number,
  boxHeight: number,
): number | null {
  if (!(naturalWidth > 0 && naturalHeight > 0 && boxWidth > 0 && boxHeight > 0)) return null;
  const k = Math.floor(Math.min(boxWidth / naturalWidth, boxHeight / naturalHeight));
  return k >= 1 ? k : null;
}

/** The auto-detect the image viewer has always used: small sprites, or the caller said so. */
export function isPixelArt(width: number | null, meta: Record<string, unknown>): boolean {
  if (meta['pixel_art'] === false) return false;
  return (width !== null && width <= 256) || meta['pixel_art'] === true;
}
