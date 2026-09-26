/**
 * Undo (plan-queue-ui §5.7): after every verdict a toast sits above the
 * controls for five seconds -- "Rejected · Undo" -- with a bar running down.
 * `Z` does the same. The window is the server's; a late undo says so and
 * leaves the next card alone.
 */
import { useEffect, useState } from 'react';
import type { Verdict } from '../../core/model.js';
import type { RecentVerdict } from '../useJudgeFlow.js';

export const TOAST_MS = 5_000;

export function verdictWord(verdict: Verdict): string {
  if (verdict === 'accept') return 'Accepted';
  if (verdict === 'reject') return 'Rejected';
  if (verdict === 'skip') return 'Skipped';
  if (verdict === 'a') return 'Picked A';
  if (verdict === 'b') return 'Picked B';
  if (Array.isArray(verdict)) return verdict.length === 0 ? 'None of these' : 'Sent';
  return 'Picked';
}

export function UndoToast({
  recent,
  late,
  onUndo,
}: {
  recent: RecentVerdict | null;
  /** bumps when an undo came too late */
  late: number;
  onUndo: () => void;
}) {
  const [visibleSeq, setVisibleSeq] = useState<number | null>(null);
  const [lateShown, setLateShown] = useState(false);

  useEffect(() => {
    if (recent === null) {
      setVisibleSeq(null);
      return;
    }
    setLateShown(false);
    setVisibleSeq(recent.seq);
    const timer = window.setTimeout(() => setVisibleSeq(null), TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [recent]);

  useEffect(() => {
    if (late === 0) return;
    setVisibleSeq(null);
    setLateShown(true);
    const timer = window.setTimeout(() => setLateShown(false), 2_000);
    return () => window.clearTimeout(timer);
  }, [late]);

  if (lateShown) {
    return (
      <div className="rv-toast on" role="status">
        <span>Too late to undo</span>
      </div>
    );
  }
  const on = recent !== null && visibleSeq === recent.seq;
  return (
    <div className={`rv-toast${on ? ' on' : ''}`} role="status" aria-hidden={on ? undefined : true}>
      {recent !== null ? (
        <>
          <span>{verdictWord(recent.verdict)}</span>
          <button type="button" onClick={onUndo} tabIndex={on ? 0 : -1} aria-keyshortcuts="Z">
            Undo
          </button>
          <i key={recent.seq} className="rv-toast-bar" style={{ animationDuration: `${TOAST_MS}ms` }} />
        </>
      ) : null}
    </div>
  );
}
