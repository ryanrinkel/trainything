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
 * Pair mode note: `on_reject` has no reject in pair mode -- B is not a
 * rejection, it is a preference -- so a pair queue set to `on_reject` behaves
 * exactly like `optional`. Nothing gates the loop and a note can still be
 * attached to either choice.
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
}

function now(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

export function useJudgeFlow(options: JudgeFlowOptions): JudgeFlow {
  const { token, mode, feedback, total, initialJudged, active, onUnauthorized } = options;

  const [card, setCard] = useState<ReviewerCard | null>(null);
  const [progress, setProgress] = useState<ReviewerProgress>({ judged: initialJudged, total });
  const [done, setDone] = useState<DoneReason | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [pending, setPending] = useState<Verdict | null>(null);

  const lock = useRef(false);
  const shownAt = useRef(now());
  const pendingMs = useRef(0);
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;

  /** `on_reject` only gates a real rejection, so single mode only. */
  const gatesVerdict = useCallback(
    (verdict: Verdict): boolean => {
      if (feedback === 'required') return true;
      if (feedback === 'on_reject' && mode === 'single') return verdict === 'reject';
      return false;
    },
    [feedback, mode],
  );

  const canAddNote =
    feedback === 'optional' || (feedback === 'on_reject' && mode === 'pair');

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
      current.total === 0 && total > 0 ? { judged: initialJudged, total } : current,
    );
  }, [initialJudged, total]);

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
  };
}
