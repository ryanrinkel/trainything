/**
 * The owner's intro (design 7.1), rendered from markdown. It appears once on
 * the landing screen and again as a sheet when the reviewer presses `?`
 * mid-loop (design 7.2).
 */
import { useMemo } from 'react';
import type { ReviewerQueueMeta } from '../../core/model.js';
import { renderMarkdown } from '../markdown.js';

/**
 * The fixed "How this works" lines under the owner's intro on the `?` sheet
 * (plan-note §5.5): the mode's verdict gesture, Skip, the note, and the way
 * back. Same words in every queue of a mode, so a reviewer who goes looking
 * for the way back finds it written down.
 */
export function howItWorks(meta: Pick<ReviewerQueueMeta, 'mode' | 'feedback'>): string[] {
  const lines: string[] = [];
  if (meta.mode === 'single') lines.push('Swipe right or tap ✓ to accept. Swipe left or tap ✕ to reject.');
  else if (meta.mode === 'pair') lines.push('Tap A or B, or swipe toward it, for the one you prefer.');
  else if (meta.mode === 'choose') lines.push('Tap the answer that fits.');
  else if (meta.mode === 'select') lines.push('Tap every answer that fits, then Done. None of these if nothing does.');
  else lines.push('Tap a line, then the name it belongs to. Done when they are placed.');
  lines.push('Skip when you can’t tell.');
  if (meta.feedback === 'required') lines.push('Every answer needs a short note. Send it with the button.');
  else if (meta.feedback === 'on_reject' && meta.mode === 'single') lines.push('After a reject you can say why. Send it with the button.');
  else if (meta.feedback !== 'off') lines.push('Add a note to say why. It goes with your next answer.');
  lines.push('Undo, under the card, takes the last one back. Tap it again to go further back.');
  return lines;
}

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
  howTo = [],
  onClose,
}: {
  title: string;
  intro: string | null;
  /** the fixed "How this works" lines (plan-note §5.5) */
  howTo?: string[];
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
        {intro ? <IntroBody intro={intro} /> : howTo.length > 0 ? null : <p className="muted">No instructions for this queue.</p>}
        {howTo.length > 0 ? (
          <section className="howto" aria-label="How this works">
            <h3 className="howto-title">How this works</h3>
            <ul>
              {howTo.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </section>
        ) : null}
        <button type="button" className="btn btn-quiet" onClick={onClose} autoFocus>
          Close
        </button>
      </div>
    </div>
  );
}
