/**
 * File item (design 7.4): the fallback that keeps the loop unbroken when a
 * kind has no viewer. Icon, filename, size, mime, download.
 */
import type { ReviewerItem } from '../../core/model.js';

export function humanBytes(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit] ?? 'KB'}`;
}

export function FileItem({ item }: { item: ReviewerItem }) {
  const size = humanBytes(item.bytes);
  return (
    <div className="file-stage">
      <svg className="file-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        <path d="M14 2v6h6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
      <div className="file-name">{item.ref}</div>
      <div className="file-meta">
        {[size, item.mime].filter((part) => part !== null && part !== '').join(' · ')}
      </div>
      {item.media_url === null ? null : (
        <a className="file-download" href={item.media_url} download={item.ref}>
          Download
        </a>
      )}
    </div>
  );
}
