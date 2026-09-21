/**
 * Small formatters the dashboard shares (plan §12 D1).
 *
 * The owner reads times ("3 min ago"), counts ("1,288") and durations
 * ("1.2 s") on every screen, so the arithmetic lives here once and is pinned
 * by unit tests instead of being re-typed per component. Nothing here touches
 * the DOM or a locale database: a fixed grouping and an explicit `now` keep
 * the output identical on every machine.
 */

/** `1288` -> `1,288`. Fixed grouping, so a screenshot reads the same anywhere. */
export function groupDigits(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const negative = value < 0;
  const digits = Math.abs(Math.round(value)).toString();
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return negative ? `-${grouped}` : grouped;
}

/**
 * "just now" / "3 min ago" / "2 h ago" / "5 d ago", and a plain date past a
 * month. `null` is an em-dash-free placeholder: nobody has arrived yet.
 */
export function relativeTime(iso: string | null, nowMs: number = Date.now()): string {
  if (iso === null || iso === '') return '—';
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return '—';
  const seconds = Math.round((nowMs - then) / 1000);
  if (seconds < 0) return 'just now';
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${Math.max(1, minutes)} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days <= 30) return `${days} d ago`;
  return shortDate(iso);
}

/** `2026-09-20` out of an ISO timestamp, without a locale in the way. */
export function shortDate(iso: string | null): string {
  if (iso === null || iso === '') return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  return `${pad(parsed.getFullYear(), 4)}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
}

/** Local date and time, minute precision: `2026-09-20 14:05`. */
export function dateTime(iso: string | null): string {
  if (iso === null || iso === '') return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  return `${shortDate(iso)} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
}

/** How long a judgment took: `820 ms`, `1.2 s`, `2 min 5 s`. */
export function duration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${Math.round(seconds - minutes * 60)} s`;
}

/** Bytes for the upload lines: `4.2 MB`. */
export function bytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0 B';
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size < 10 ? size.toFixed(1) : Math.round(size)} ${units[unit] ?? 'KB'}`;
}

/** Percent for the bars, clamped, never dividing by an empty queue. */
export function percent(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((part / whole) * 100)));
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

/**
 * `<input type="datetime-local">` wants local wall time with no zone; the API
 * wants an ISO string carrying one (`CompletionSchema.deadline`). These two
 * are the translation, and they round-trip: an instant put into the input and
 * read back out is the same instant, whatever the machine's zone.
 */
export function toLocalInput(iso: string | null): string {
  if (iso === null || iso === '') return '';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '';
  return `${pad(parsed.getFullYear(), 4)}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T${pad(
    parsed.getHours(),
  )}:${pad(parsed.getMinutes())}`;
}

export function fromLocalInput(value: string): string | null {
  if (value.trim() === '') return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const offsetMinutes = -parsed.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const zone = `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  return `${pad(parsed.getFullYear(), 4)}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T${pad(
    parsed.getHours(),
  )}:${pad(parsed.getMinutes())}:00${zone}`;
}
