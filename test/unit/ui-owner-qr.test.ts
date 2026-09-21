/**
 * The share link's QR code (plan §12 D1). The library is a devDependency that
 * Vite bundles into the dashboard, so nothing here reaches the published
 * package; what is worth pinning is that a tunnel-sized URL still produces a
 * matrix, that the quiet zone is in the viewBox, and that an impossible input
 * gives no code rather than a broken one.
 */
import { describe, expect, it } from 'vitest';
import { qrPath } from '../../src/ui/owner/qr.js';

describe('qrPath', () => {
  it('encodes a tunnel URL with a quiet zone around it', () => {
    const path = qrPath('https://sprite-check-demo.trycloudflare.com/r/smoke-sprites');
    expect(path).not.toBeNull();
    expect(path?.count).toBeGreaterThan(20);
    expect(path?.size).toBe((path?.count ?? 0) + 4);
    expect(path?.d.startsWith('M')).toBe(true);
  });

  it('is deterministic, so a redraw never reshuffles the code', () => {
    const url = 'http://127.0.0.1:4747/r/sprites';
    expect(qrPath(url)).toEqual(qrPath(url));
  });

  it('has no code for an empty link and none for one that cannot fit', () => {
    expect(qrPath('')).toBeNull();
    expect(qrPath('x'.repeat(10_000))).toBeNull();
  });
});
