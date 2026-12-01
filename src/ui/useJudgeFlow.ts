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
 *
 * The stack (plan-queue-ui §6.1)
 * ------------------------------
 * Every `next` and `judge` asks `ahead=1`, so the hook holds two cards: the
 * one on screen and `upcoming`, whose image is warmed before it is uncovered.
 * A verdict shows `upcoming` at once -- the card on screen changes the moment
 * the reviewer decides, not a round trip later -- and the judge response
 * confirms it (the server is told which card is drawn, and prefers it). On the
 * rare response that disagrees the card is swapped quietly. A failed judge
 * puts everything back: the card, the note, the count.
 *
 * Undo (design 7.2, plan-note §5)
 * -------------------------------
 * `history` is this session's verdicts, newest last, each with the note it
 * was sent with and whether a note sheet was gating it. `recent` is the last
 * one. There is no clock: `undo` asks the server to take `recent` back (the
 * server only ever agrees to the reviewer's newest judgment in an open
 * queue), and on success the judged card is on top again exactly as it stood
 * before Send -- docked with its note refilled when a note gated it, at rest
 * with the note open when an optional note rode along -- and the one that
 * replaced it goes back to being `upcoming`. Undo again takes the one before.
 * `undone` tells the screen which card came back and from which side, so it
 * can fly it in.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  DoneReason,
  Feedback,
  Mode,
  NextResponse,
  ReviewerCard,
  ReviewerProgress,
  Verdict,
} from '../core/model.js';
import { ApiError, judge as apiJudge, next as apiNext, undo as apiUndo } from './api.js';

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

/** `refused`: the server said no (a newer verdict elsewhere, or the queue closed). */
export type UndoOutcome = 'undone' | 'refused' | 'ignored';

/** How many verdicts one session can walk back. */
export const HISTORY_CAP = 50;

/** A verdict sent this session, kept so undo can put the card back as it was. `seq` changes on every verdict. */
export interface RecentVerdict {
  seq: number;
  card: ReviewerCard;
  verdict: Verdict;
  /** the note it was sent with, untrimmed; '' for none */
  note: string;
  /** a note sheet was gating it: the card comes back docked */
  gated: boolean;
  /** the decision time it was sent with */
  ms: number;
}

/** "Rejecting", "Accepting", ... : what a docked card is waiting to become. */
export function verdictGerund(verdict: Verdict): string {
  if (verdict === 'accept') return 'Accepting';
  if (verdict === 'reject') return 'Rejecting';
  if (verdict === 'skip') return 'Skipping';
  if (verdict === 'a') return 'Picking A';
  if (verdict === 'b') return 'Picking B';
  if (Array.isArray(verdict)) return verdict.length === 0 ? 'None of these' : 'Sending';
  return 'Picking';
}

export interface JudgeFlow {
  loading: boolean;
  /** a request is in flight; verdicts are ignored until it lands */
  busy: boolean;
  card: ReviewerCard | null;
  /** the card after this one, already fetched; drawn behind it */
  upcoming: ReviewerCard | null;
  progress: ReviewerProgress;
  done: DoneReason | null;
  error: string | null;
  clearError: () => void;
  /** true when the card should show an "Add a note" affordance */
  canAddNote: boolean;
  noteOpen: boolean;
  /** true when the open note is gating a verdict that has already been chosen */
  noteGating: boolean;
  /** the verdict the open note is gating, or null */
  pending: Verdict | null;
  noteText: string;
  noteLabel: string;
  /** Send is disabled while the note is empty */
  noteRequired: boolean;
  setNoteText: (value: string) => void;
  openNote: () => void;
  cancelNote: () => void;
  /** false when the verdict was ignored (a request in flight, or no card) */
  choose: (verdict: Verdict) => boolean;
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
  /** the last verdict sent this session, until it is undone or the next one replaces it */
  recent: RecentVerdict | null;
  /** take `recent` back: `refused` when the server said no, `ignored` when there was nothing to take back */
  undo: () => Promise<UndoOutcome>;
  /** the card an undo just brought back, and the verdict it had; `seq` matches the undone verdict */
  undone: RecentVerdict | null;
}

function now(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

/** Start downloading a card's images so they are decoded before it is uncovered. */
function warm(card: ReviewerCard | null): void {
  if (card === null || typeof Image === 'undefined') return;
  for (const item of card.items) {
    if (item.kind !== 'image' || item.media_url === null) continue;
    const img = new Image();
    img.decoding = 'async';
    img.src = item.media_url;
  }
}

export function useJudgeFlow(options: JudgeFlowOptions): JudgeFlow {
  const { token, mode, feedback, total, initialJudged, target, active, onUnauthorized } = options;

  const [card, setCardState] = useState<ReviewerCard | null>(null);
  const [upcoming, setUpcomingState] = useState<ReviewerCard | null>(null);
  const [progress, setProgressState] = useState<ReviewerProgress>({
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
  const [history, setHistoryState] = useState<RecentVerdict[]>([]);
  const [undone, setUndone] = useState<RecentVerdict | null>(null);

  const lock = useRef(false);
  // Verdict requests, one after another (see `submit`); `epoch` bumps when one
  // fails, which cancels the ones queued behind it.
  const chain = useRef<Promise<void>>(Promise.resolve());
  const inFlight = useRef(0);
  const epoch = useRef(0);
  const shownAt = useRef(now());
  const pendingMs = useRef(0);
  const seq = useRef(0);
  // Mirrors of state for the async paths, which must not read a stale render.
  const cardRef = useRef<ReviewerCard | null>(null);
  const upcomingRef = useRef<ReviewerCard | null>(null);
  const progressRef = useRef(progress);
  const historyRef = useRef<RecentVerdict[]>([]);
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  // null before the first progress that names a target; true while the reviewer
  // is below it; false once it has fired, or once we have seen that they walked
  // in already past it.
  const armed = useRef<boolean | null>(null);

  const setCard = useCallback((next: ReviewerCard | null): void => {
    if (next !== null && next.id !== cardRef.current?.id) shownAt.current = now();
    cardRef.current = next;
    setCardState(next);
  }, []);

  const setUpcoming = useCallback((next: ReviewerCard | null): void => {
    upcomingRef.current = next;
    setUpcomingState(next);
    warm(next);
  }, []);

  const setProgress = useCallback((next: ReviewerProgress): void => {
    progressRef.current = next;
    setProgressState(next);
  }, []);

  const setHistory = useCallback((next: RecentVerdict[]): void => {
    historyRef.current = next;
    setHistoryState(next);
  }, []);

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

  const clearNote = useCallback((): void => {
    setNoteOpen(false);
    setNoteText('');
    setPending(null);
  }, []);

  /** Take a `next` answer: the card, the one after it, the count. */
  const apply = useCallback(
    (response: NextResponse): void => {
      setProgress(response.progress);
      if (response.done) {
        setDone(response.reason);
        setCard(null);
        setUpcoming(null);
        return;
      }
      setDone(null);
      setCard(response.card);
      setUpcoming(response.upcoming ?? null);
    },
    [setCard, setProgress, setUpcoming],
  );

  /** Fetch and show the next card. Assumes the caller holds the lock. */
  const fetchNext = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const response = await apiNext(token);
      setError(null);
      clearNote();
      apply(response);
    } catch (err) {
      fail(err);
    } finally {
      setLoading(false);
    }
  }, [apply, clearNote, fail, token]);

  /**
   * Send a verdict. The stack moves at once -- `upcoming` becomes the card --
   * and the request joins a chain behind any still in flight, so a reviewer
   * who judges faster than the round trip loses nothing. Only the last
   * request in the chain applies its `next` answer; the ones before it were
   * answering about cards already gone. A failure puts everything back to
   * the card that failed, drops the requests queued behind it (their cards
   * come back from the server in order), and shows the error.
   */
  const submit = useCallback(
    (verdict: Verdict, note: string): void => {
      const current = cardRef.current;
      if (!current) return;
      const trimmed = note.trim();
      const before = {
        upcoming: upcomingRef.current,
        progress: progressRef.current,
        history: historyRef.current,
        noteOpen,
        noteText,
        pending,
      };
      const ms = pendingMs.current;

      const shown = before.upcoming;
      seq.current += 1;
      setHistory(
        [
          ...before.history,
          { seq: seq.current, card: current, verdict, note: trimmed === '' ? '' : note, gated: pending !== null && noteOpen, ms },
        ].slice(-HISTORY_CAP),
      );
      setUndone(null);
      clearNote();
      setCard(shown);
      setUpcoming(null);
      setProgress({ ...before.progress, judged: before.progress.judged + 1 });
      if (shown === null) setLoading(true);

      const era = epoch.current;
      inFlight.current += 1;
      setBusy(true);
      chain.current = chain.current.then(async () => {
        if (epoch.current !== era) return;
        try {
          const response = await apiJudge(
            token,
            { card_id: current.id, verdict, ...(trimmed === '' ? {} : { note: trimmed }), ms },
            shown?.id ?? null,
          );
          setError(null);
          if (inFlight.current === 1) {
            if (response.next) apply(response.next);
            else apply(await apiNext(token));
          }
        } catch (err) {
          // Already judged (a double tap, or a reload): nothing to fix.
          if (err instanceof ApiError && err.status === 409) {
            if (inFlight.current === 1) {
              try {
                apply(await apiNext(token));
              } catch (again) {
                fail(again);
              }
            }
            return;
          }
          // Anything else -- a 400, a dropped connection -- puts the card, the
          // note and the count back exactly as they were, so the reviewer can
          // fix it and try again.
          epoch.current += 1;
          setCard(current);
          setUpcoming(before.upcoming);
          setProgress(before.progress);
          setHistory(before.history);
          setNoteOpen(before.noteOpen);
          setNoteText(before.noteText);
          setPending(before.pending);
          fail(err);
        } finally {
          inFlight.current -= 1;
          if (inFlight.current === 0) {
            setBusy(false);
            setLoading(false);
          }
        }
      });
    },
    [apply, clearNote, fail, noteOpen, noteText, pending, setCard, setHistory, setProgress, setUpcoming, token],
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
    const current = progressRef.current;
    if (current.total === 0 && (total > 0 || target !== null)) {
      setProgress({ judged: initialJudged, total, target });
    }
  }, [initialJudged, setProgress, target, total]);

  // The target crossing. Every `progress` here came from the server (or the
  // seed above, or a verdict the server is confirming), so this watches the
  // real count and nothing else.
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
    setUpcoming(null);
    setDone(null);
    clearNote();
    setTargetReached(false);
    setStoppedAtTarget(false);
    setHistory([]);
    setUndone(null);
  }, [active, clearNote, setCard, setHistory, setUpcoming]);

  // First card, and re-entry after the landing screen.
  useEffect(() => {
    if (!active) return;
    if (card !== null || done !== null) return;
    if (lock.current) return;
    // A verdict on the last card leaves `card` null until its answer lands,
    // and that answer is what says "done". Asking `next` here as well races
    // it: over a slow link the `next` can reach the server before the verdict
    // does and hand the same card back, which then replaces the Done screen.
    if (inFlight.current > 0) return;
    void withLock(fetchNext);
  }, [active, card, done, fetchNext, withLock]);

  const choose = useCallback(
    (verdict: Verdict): boolean => {
      if (cardRef.current === null || lock.current) return false;
      // ms is measured card-shown -> verdict-chosen, so time spent typing a
      // note is not counted against the decision (design 9).
      pendingMs.current = Math.max(0, Math.round(now() - shownAt.current));
      if (gatesVerdict(verdict)) {
        setPending(verdict);
        setNoteOpen(true);
        return true;
      }
      submit(verdict, canAddNote ? noteText : '');
      return true;
    },
    [canAddNote, card, gatesVerdict, noteText, submit],
  );

  /** Send the verdict the note is gating, with the note. Nothing to send without one. */
  const sendNote = useCallback((): void => {
    if (pending === null) return;
    if (feedback === 'required' && noteText.trim() === '') return;
    const verdict = pending;
    submit(verdict, noteText);
  }, [feedback, noteText, pending, submit]);

  const skipNote = useCallback((): void => {
    if (pending === null) return;
    const verdict = pending;
    submit(verdict, '');
  }, [pending, submit]);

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

  const undo = useCallback(async (): Promise<UndoOutcome> => {
    const last = historyRef.current.at(-1) ?? null;
    if (last === null || lock.current) return 'ignored';
    let outcome: UndoOutcome = 'ignored';
    await withLock(async () => {
      // The verdict being undone may still be on its way to the server.
      await chain.current;
      if (historyRef.current.at(-1) !== last) return;
      try {
        const response = await apiUndo(token, last.card.id);
        setProgress(response.progress);
        if (!response.ok) {
          // Not the newest any more (another tab judged since): this
          // session's list no longer matches the server's, so drop it.
          outcome = 'refused';
          setHistory([]);
          return;
        }
        outcome = 'undone';
        // The card that replaced it goes back behind it; whatever was behind
        // that is dropped, and the next judge answer brings a fresh one.
        setUpcoming(cardRef.current);
        setDone(null);
        setStoppedAtTarget(false);
        setTargetReached(false);
        setCard(last.card);
        // Back as it stood the moment before Send (plan-note §5.3).
        if (last.gated) {
          pendingMs.current = last.ms;
          setPending(last.verdict);
          setNoteText(last.note);
          setNoteOpen(true);
        } else if (last.note !== '') {
          setPending(null);
          setNoteText(last.note);
          setNoteOpen(true);
        } else {
          clearNote();
        }
        setUndone(last);
        setHistory(historyRef.current.slice(0, -1));
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          // The queue closed: what it was closed with stands.
          outcome = 'refused';
          setHistory([]);
          return;
        }
        fail(err);
      }
    });
    return outcome;
  }, [clearNote, fail, setCard, setHistory, setProgress, setUpcoming, token, withLock]);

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
  // The label names the verdict the sheet is holding (plan-note §4.2).
  const noteLabel =
    noteGating && pending !== null
      ? feedback === 'required'
        ? `${verdictGerund(pending)} · add a note (required)`
        : `${verdictGerund(pending)} · why? (optional)`
      : 'Note (optional)';

  return {
    loading,
    busy,
    card,
    upcoming,
    progress,
    done,
    error,
    clearError: useCallback(() => setError(null), []),
    canAddNote,
    noteOpen,
    noteGating,
    pending: noteGating ? pending : null,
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
    recent: history.at(-1) ?? null,
    undo,
    undone,
  };
}
