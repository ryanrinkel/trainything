/**
 * The review loop and the feedback state machine (design 7.2).
 *
 * One hook owns everything between "a card is on screen" and "the next card is
 * on screen": fetching, timing, the note field for all four `feedback` modes,
 * and the in-flight lock that makes double submits impossible.
 *
 * Feedback modes
 * --------------
 *   off        no note field, ever.
 *   optional   an "Add a note" affordance sits on the card. It never blocks:
 *              whatever is typed rides along with the next verdict.
 *   on_reject  Reject opens a note gate ("Why? (optional)") before the next
 *              card, with Send and Skip note. Accept and Skip submit at once.
 *   required   every verdict, Skip included, opens the gate first. Send stays
 *              disabled until the note is non-empty; a server 400 is shown and
 *              the card is kept.
 *
 * Modes without a reject: `on_reject` has no rejection to hang on in pair,
 * choose, select or match -- B is not a rejection, it is a preference; an
 * option id is not a rejection either -- so those queues behave exactly like
 * `optional`. Nothing gates the loop and a note can still ride along.
 *
 * The verdict this hook submits is whatever the mode's control produced: a
 * string, a list of option ids, or a list of [left, right] pairs. Building
 * that value is the screen's job (see useSelection.ts); sending it, timing it
 * and locking out double submits is this one's.
 *
 * The target
 * ----------
 * A queue may carry a soft per-reviewer target. It is presentation only: the
 * server never stops serving cards for it, so this hook only marks the
 * *crossing*. The first time `judged` reaches the target inside one session
 * `targetReached` goes true and the Review screen shows an interstitial where
 * the next card would be -- the card itself is already loaded behind it.
 * `acknowledgeTarget` puts it away for the rest of the session (it can only
 * fire once), `stopAtTarget` ends the session locally, and `resumeFromTarget`
 * walks that back. A reviewer who arrives already past the target never sees
 * it: crossing, not state.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  DoneReason,
  Feedback,
  Mode,
  ReviewerCard,
  ReviewerProgress,
  Verdict,
} from '../core/model.js';
import { ApiError, judge as apiJudge, next as apiNext } from './api.js';

export interface JudgeFlowOptions {
  token: string;
  mode: Mode;
  feedback: Feedback;
  total: number;
  initialJudged: number;
  /** the queue's soft per-reviewer goal, or null */
  target: number | null;
  /** false while the reviewer is on the landing screen */
  active: boolean;
  /** the cookie went away: back to the landing screen */
  onUnauthorized: () => void;
}

export interface JudgeFlow {
  loading: boolean;
  /** a request is in flight; every control is disabled */
  busy: boolean;
  card: ReviewerCard | null;
  progress: ReviewerProgress;
  done: DoneReason | null;
  error: string | null;
  clearError: () => void;
  /** true when the card should show an "Add a note" affordance */
  canAddNote: boolean;
  noteOpen: boolean;
  /** true when the open note is gating a verdict that has already been chosen */
  noteGating: boolean;
  noteText: string;
  noteLabel: string;
  /** Send is disabled while the note is empty */
  noteRequired: boolean;
  setNoteText: (value: string) => void;
  openNote: () => void;
  cancelNote: () => void;
  choose: (verdict: Verdict) => void;
  sendNote: () => void;
  skipNote: () => void;
  /** the target was just crossed: the interstitial stands in for the next card */
  targetReached: boolean;
  /** Keep going: put the interstitial away for the rest of the session */
  acknowledgeTarget: () => void;
  /** I'm done: end the session locally, without telling the server anything */
  stopAtTarget: () => void;
  /** true while the reviewer has stopped at the target; a server `done` wins */
  stoppedAtTarget: boolean;
  /** Actually, keep going: back into the loop from the Done screen */
  resumeFromTarget: () => void;
}

function now(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

export function useJudgeFlow(options: JudgeFlowOptions): JudgeFlow {
  const { token, mode, feedback, total, initialJudged, target, active, onUnauthorized } = options;

  const [card, setCard] = useState<ReviewerCard | null>(null);
  const [progress, setProgress] = useState<ReviewerProgress>({
    judged: initialJudged,
    total,
    target,
  });
  const [done, setDone] = useState<DoneReason | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [pending, setPending] = useState<Verdict | null>(null);
  const [targetReached, setTargetReached] = useState(false);
  const [stoppedAtTarget, setStoppedAtTarget] = useState(false);

  const lock = useRef(false);
  const shownAt = useRef(now());
  const pendingMs = useRef(0);
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  // null before the first progress that names a target; true while the reviewer
  // is below it; false once it has fired, or once we have seen that they walked
  // in already past it.
  const armed = useRef<boolean | null>(null);

  /** `on_reject` only gates a real rejection, so single mode only. */
  const gatesVerdict = useCallback(
    (verdict: Verdict): boolean => {
      if (feedback === 'required') return true;
      if (feedback === 'on_reject' && mode === 'single') return verdict === 'reject';
      return false;
    },
    [feedback, mode],
  );

  // `on_reject` has no reject to hang on outside single mode, so it reads as
  // `optional` there: nothing gates the loop and a note can still ride along
  // (plan-modes §2.8).
  const canAddNote = feedback === 'optional' || (feedback === 'on_reject' && mode !== 'single');

  const fail = useCallback((err: unknown): void => {
    if (err instanceof ApiError) {
      if (err.status === 401) {
        unauthorized.current();
        return;
      }
      setError(err.message);
      return;
    }
    setError(err instanceof Error ? err.message : 'Something went wrong.');
  }, []);

  /** Fetch and show the next card. Assumes the caller holds the lock. */
  const fetchNext = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const response = await apiNext(token);
      setProgress(response.progress);
      setError(null);
      setNoteOpen(false);
      setNoteText('');
      setPending(null);
      if (response.done) {
        setDone(response.reason);
        setCard(null);
      } else {
        setDone(null);
        setCard(response.card);
        shownAt.current = now();
      }
    } catch (err) {
      fail(err);
    } finally {
      setLoading(false);
    }
  }, [fail, token]);

  const submit = useCallback(
    async (verdict: Verdict, note: string): Promise<void> => {
      const current = card;
      if (!current) return;
      const trimmed = note.trim();
      try {
        const response = await apiJudge(token, {
          card_id: current.id,
          verdict,
          ...(trimmed === '' ? {} : { note: trimmed }),
          ms: pendingMs.current,
        });
        setProgress(response.progress);
        await fetchNext();
      } catch (err) {
        // Already judged (a double tap that beat the lock, or a reload):
        // nothing to fix, just move on.
        if (err instanceof ApiError && err.status === 409) {
          await fetchNext();
          return;
        }
        // 400 is a validation message ("note required"): keep the card and the
        // note field exactly as they are so the reviewer can fix it.
        fail(err);
      }
    },
    [card, fail, fetchNext, token],
  );

  const withLock = useCallback(async (fn: () => Promise<void>): Promise<void> => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await fn();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, []);

  // The queue meta arrives after the first render, so seed the counter from it
  // until the first `next` response carries the authoritative progress.
  useEffect(() => {
    setProgress((current) =>
      current.total === 0 && (total > 0 || target !== null)
        ? { judged: initialJudged, total, target }
        : current,
    );
  }, [initialJudged, target, total]);

  // The target crossing. Every `progress` here came from the server (or the
  // seed above), so this watches the real count and nothing else.
  useEffect(() => {
    const goal = progress.target;
    if (goal === null || goal <= 0) return;
    if (armed.current === null) {
      armed.current = progress.judged < goal;
      return;
    }
    if (!armed.current || progress.judged < goal) return;
    armed.current = false;
    setTargetReached(true);
  }, [progress]);

  // Leaving the loop (a 401 sent us back to the landing screen) drops the
  // card, so re-entering always asks the server for a fresh one rather than
  // resuming against a possibly different reviewer.
  useEffect(() => {
    if (active) return;
    setCard(null);
    setDone(null);
    setNoteOpen(false);
    setNoteText('');
    setPending(null);
    setTargetReached(false);
    setStoppedAtTarget(false);
  }, [active]);

  // First card, and re-entry after the landing screen.
  useEffect(() => {
    if (!active) return;
    if (card !== null || done !== null) return;
    if (lock.current) return;
    void withLock(fetchNext);
  }, [active, card, done, fetchNext, withLock]);

  const choose = useCallback(
    (verdict: Verdict): void => {
      if (!card || lock.current) return;
      // ms is measured card-shown -> verdict-chosen, so time spent typing a
      // note is not counted against the decision (design 9).
      pendingMs.current = Math.max(0, Math.round(now() - shownAt.current));
      if (gatesVerdict(verdict)) {
        setPending(verdict);
        setNoteOpen(true);
        return;
      }
      void withLock(() => submit(verdict, canAddNote ? noteText : ''));
    },
    [canAddNote, card, gatesVerdict, noteText, submit, withLock],
  );

  const sendNote = useCallback((): void => {
    if (pending === null) {
      // The inline (non-gating) note: Enter just tucks the field away.
      setNoteOpen(false);
      return;
    }
    if (feedback === 'required' && noteText.trim() === '') return;
    const verdict = pending;
    void withLock(() => submit(verdict, noteText));
  }, [feedback, noteText, pending, submit, withLock]);

  const skipNote = useCallback((): void => {
    if (pending === null) return;
    const verdict = pending;
    void withLock(() => submit(verdict, ''));
  }, [pending, submit, withLock]);

  const openNote = useCallback((): void => {
    if (!canAddNote) return;
    setNoteOpen(true);
  }, [canAddNote]);

  /** Escape: close the note. If it was gating a verdict, that verdict is dropped. */
  const cancelNote = useCallback((): void => {
    if (lock.current) return;
    setNoteOpen(false);
    setPending(null);
  }, []);

  /** Keep going. `armed` is already spent, so this is the last time it shows. */
  const acknowledgeTarget = useCallback((): void => {
    setTargetReached(false);
  }, []);

  const stopAtTarget = useCallback((): void => {
    setTargetReached(false);
    setStoppedAtTarget(true);
  }, []);

  // The card behind the interstitial was never dropped, so coming back is a
  // screen change, not a request.
  const resumeFromTarget = useCallback((): void => {
    setStoppedAtTarget(false);
  }, []);

  const noteGating = pending !== null && noteOpen;
  const noteLabel = noteGating
    ? feedback === 'required'
      ? 'Add a note (required)'
      : 'Why? (optional)'
    : 'Note (optional)';

  return {
    loading,
    busy,
    card,
    progress,
    done,
    error,
    clearError: useCallback(() => setError(null), []),
    canAddNote,
    noteOpen,
    noteGating,
    noteText,
    noteLabel,
    noteRequired: noteGating && feedback === 'required',
    setNoteText,
    openNote,
    cancelNote,
    choose,
    sendNote,
    skipNote,
    targetReached,
    acknowledgeTarget,
    stopAtTarget,
    stoppedAtTarget,
    resumeFromTarget,
  };
}
