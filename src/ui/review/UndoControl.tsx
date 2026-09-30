/**
 * Undo (plan-note §5.2): the last verdict's word and a way back, in the row
 * under the card -- "Rejected · Undo" -- until the next verdict changes the
 * word. No clock and no draining bar. The row sits outside the stage and the
 * sheet, so a phone keyboard going down neither covers it nor moves it. `Z`
 * does the same on a desktop. After an undo it names the verdict before that
 * one, so the way back is always the same tap. When the server says no it
 * reads "Can't undo that one" for two seconds and clears.
 */
import { useEffect, useState } from 'react';
import type { Verdict } from '../../core/model.js';
import type { RecentVerdict } from '../useJudgeFlow.js';

export const REFUSED_MS = 2_000;

export function verdictWord(verdict: Verdict): string {
  if (verdict === 'accept') return 'Accepted';
  if (verdict === 'reject') return 'Rejected';
  if (verdict === 'skip') return 'Skipped';
  if (verdict === 'a') return 'Picked A';
  if (verdict === 'b') return 'Picked B';
  if (Array.isArray(verdict)) return verdict.length === 0 ? 'None of these' : 'Sent';
  return 'Picked';
}

function IconUndo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
    </svg>
  );
}

export function UndoControl({
  recent,
  refused,
  onUndo,
  disabled = false,
}: {
  recent: RecentVerdict | null;
  /** bumps when the server refused an undo */
  refused: number;
  onUndo: () => void;
  disabled?: boolean;
}) {
  const [refusedShown, setRefusedShown] = useState(false);

  useEffect(() => {
    if (refused === 0) return;
    setRefusedShown(true);
    const timer = window.setTimeout(() => setRefusedShown(false), REFUSED_MS);
    return () => window.clearTimeout(timer);
  }, [refused]);

  if (refusedShown) {
    return (
      <div className="rv-undo" role="status">
        <span className="rv-undo-refused">Can&rsquo;t undo that one</span>
      </div>
    );
  }
  if (recent === null) return <div className="rv-undo" role="status" />;
  return (
    <div className="rv-undo" role="status">
      <span className="rv-undo-word">{verdictWord(recent.verdict)}</span>
      <button
        type="button"
        className="rv-undo-btn"
        onClick={onUndo}
        disabled={disabled}
        aria-keyshortcuts="Z"
        aria-label={`Undo: ${verdictWord(recent.verdict).toLowerCase()}`}
      >
        <IconUndo />
        <span className="rv-undo-label">Undo</span>
        <kbd className="rv-keycap" aria-hidden="true">
          Z
        </kbd>
      </button>
    </div>
  );
}
