/**
 * The share link as a QR code (plan §12 D1): the owner holds up a phone rather
 * than typing a tunnel hostname.
 *
 * `qrcode-generator` is a devDependency on purpose. Vite bundles it into the
 * dashboard, so the published package still installs with zero runtime
 * dependencies — the point of `npx -y trainything`. The module matrix comes
 * out as one SVG path (one `M x y h w v h h-w z` per dark module) so the code
 * renders with the page's own colours and stays crisp at any size, without an
 * `<img>` or a data URI.
 */
import qrcode from 'qrcode-generator';

export interface QrPath {
  /** modules per side, without the quiet zone */
  count: number;
  /** viewBox side: count + 2 * margin */
  size: number;
  margin: number;
  /** the `d` of a single path covering every dark module */
  d: string;
}

/**
 * Error correction M and an automatic type number: a tunnel URL is ~60 bytes,
 * which lands around version 4 and stays readable at 176px.
 */
export function qrPath(text: string, margin = 2): QrPath | null {
  if (text === '') return null;
  let code;
  try {
    code = qrcode(0, 'M');
    code.addData(text);
    code.make();
  } catch {
    // Too much data for the largest type: no code rather than a broken one.
    return null;
  }

  const count = code.getModuleCount();
  const parts: string[] = [];
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (code.isDark(row, col)) parts.push(`M${col + margin} ${row + margin}h1v1h-1z`);
    }
  }
  return { count, size: count + margin * 2, margin, d: parts.join('') };
}
