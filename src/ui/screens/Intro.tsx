/**
 * The owner's intro (design 7.1), rendered from markdown. It appears once on
 * the landing screen and again as a sheet when the reviewer presses `?`
 * mid-loop (design 7.2).
 */
import { useMemo } from 'react';
import { renderMarkdown } from '../markdown.js';

export function IntroBody({ intro }: { intro: string | null }) {
  const html = useMemo(() => (intro ? renderMarkdown(intro) : ''), [intro]);
  if (!intro) return null;
  // Safe: markdown.ts escapes the whole source before it transforms anything,
  // so every tag in `html` was emitted by us.
  return <div className="intro" dangerouslySetInnerHTML={{ __html: html }} />;
}

export function IntroSheet({
  title,
  intro,
  onClose,
}: {
  title: string;
  intro: string | null;
  onClose: () => void;
}) {
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="sheet-title">{title}</h2>
        {intro ? <IntroBody intro={intro} /> : <p className="muted">No instructions for this queue.</p>}
        <button type="button" className="btn btn-quiet" onClick={onClose} autoFocus>
          Close
        </button>
      </div>
    </div>
  );
}
