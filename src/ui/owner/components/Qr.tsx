/**
 * The share link as a QR code (plan §12 D1): "Scan on a phone".
 *
 * Inline SVG, dark modules drawn in the page's foreground colour on the panel
 * colour, with a quiet zone in the viewBox. No `<img>`, so it inherits the
 * theme and prints sharp.
 */
import { useMemo } from 'react';
import { qrPath } from '../qr.js';

export function Qr({ value, size = 176 }: { value: string; size?: number }) {
  const path = useMemo(() => qrPath(value), [value]);
  if (path === null) return null;
  return (
    <div className="o-qr">
      <svg
        className="o-qr-svg"
        width={size}
        height={size}
        viewBox={`0 0 ${path.size} ${path.size}`}
        role="img"
        aria-label="QR code for the share link"
        shapeRendering="crispEdges"
      >
        <rect width={path.size} height={path.size} className="o-qr-bg" />
        <path d={path.d} className="o-qr-fg" />
      </svg>
      <p className="o-hint">Scan on a phone</p>
    </div>
  );
}
