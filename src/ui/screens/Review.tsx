/**
 * Review loop (design 7.2, plan-modes §3, plan-queue-ui §4). One card on a
 * stack; the question pinned above it; the controls under it. Buttons,
 * keyboard and -- in single and side-by-side pair mode -- the swipe are all
 * live at once; buttons exist so nobody has to discover the keys or the
 * gesture.
 *
 * Five modes, one loop. What changes is the control under the media and what
 * counts as "answered":
 *
 *   single / pair   left = reject (A), right = accept (B) -- one gesture
 *   choose          a row of chips; 1-9 and 0, or a tap -- one gesture
 *   select          the same chips, toggling; Done (n) or None of these
 *   match           two columns; tap a line, tap a name; Done (k of n)
 *
 * Everywhere: S = skip, N = open a note, ? = show the intro again, Escape =
 * close the intro or the note, Z = undo (App.tsx owns that one, so it works
 * from the Done screen too). None of them fire while an image is open in the
 * light box, whose Escape only closes it. Enter in the note field only finishes typing
 * (NoteSheet.tsx handles it there; plan-note §4.1), so no key on a keyboard
 * ever throws a card. In select and match Enter is Done when nothing else has
 * the key -- the confirm the CAPTCHA precedent asks for.
 *
 * The row under the card holds the note on the left -- "Add a note", or the
 * first words of a hidden one -- and the undo on the right (plan-note §5.2).
 *
 * The screen is exactly the visible viewport and never scrolls as a whole:
 * the header, the prompt and the controls keep their height and the card
 * takes what is left, so the question is on screen in every mode, with long
 * text and with the note open (plan-queue-ui §4.1, gate U1).
 *
 * When the soft target is crossed an interstitial takes the card's place for
 * one beat -- Enter, or Keep going, and the card that was already loaded is
 * back. Verdict keys are ignored while it stands, so nobody judges the card
 * they cannot see.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ReviewerCard, ReviewerQueueMeta, Verdict } from '../../core/model.js';
import { Chips, keyForIndex } from '../controls/Chips.js';
import { MatchBoard } from '../controls/MatchBoard.js';
import { useLightboxOpen } from '../media/Lightbox.js';
import { Media } from '../media/Media.js';
import { progressLabel } from '../progress.js';
import { ControlsBar } from '../review/ControlsBar.js';
import { IconCheck, IconPencil } from '../review/icons.js';
import { NoteSheet } from '../review/NoteSheet.js';
import { Prompt } from '../review/Prompt.js';
import { Stack } from '../review/Stack.js';
import { verdictWord } from '../review/UndoControl.js';
import { useChipSelection, useMatchSelection } from '../useSelection.js';
import { useKeys } from '../useKeys.js';
import type { JudgeFlow } from '../useJudgeFlow.js';
import type { KeyMap } from '../useKeys.js';

const NUDGED_KEY = 'trainything.nudged';

/** Swipe needs somewhere to throw the card: single mode, or two images side by side. */
function swipeable(mode: string, card: ReviewerCard | null): boolean {
  if (card === null) return false;
  if (mode === 'single') return true;
  if (mode === 'pair') return card.items.length >= 2 && card.items.slice(0, 2).every((i) => i.kind === 'image');
  return false;
}

/** Once per browser, touch screens only (§5.6). */
function wantsNudge(): boolean {
  try {
    if (typeof matchMedia !== 'function' || !matchMedia('(pointer: coarse)').matches) return false;
    return localStorage.getItem(NUDGED_KEY) === null;
  } catch {
    return false;
  }
}

export function Review({
  meta,
  flow,
  introOpen,
  onOpenIntro,
  onCloseIntro,
  undoControl,
}: {
  meta: ReviewerQueueMeta;
  flow: JudgeFlow;
  introOpen: boolean;
  onOpenIntro: () => void;
  onCloseIntro: () => void;
  /** the undo control (App owns undo); it sits in the row under the card */
  undoControl: ReactNode;
}) {
  const noteRef = useRef<HTMLTextAreaElement | null>(null);
  const mode = meta.mode;
  const pair = mode === 'pair';
  const twoWay = mode === 'single' || pair;
  const left: Verdict = pair ? 'a' : 'reject';
  const right: Verdict = pair ? 'b' : 'accept';
  const card = flow.card;

  // The server has already resolved the card's list against the queue's; the
  // queue's own list is the fallback for the beat before the first card lands.
  const options = card?.options ?? meta.options ?? [];
  const chips = useChipSelection(card?.id ?? null);
  const match = useMatchSelection(card?.id ?? null);

  const [nudge, setNudge] = useState(wantsNudge);
  const onNudged = useCallback((): void => {
    setNudge(false);
    try {
      localStorage.setItem(NUDGED_KEY, '1');
    } catch {
      // Private mode: it may show again next time, which is harmless.
    }
  }, []);

  const locked = introOpen || flow.noteGating || flow.targetReached;
  const controlsDisabled = card === null || flow.noteGating || flow.targetReached;
  const typingNote = (): boolean => document.activeElement === noteRef.current;

  const decide = (verdict: Verdict): boolean => {
    if (nudge) onNudged();
    return flow.choose(verdict);
  };

  /** select and match: send the draft the reviewer has been building. */
  const submitDraft = (): void => {
    if (controlsDisabled) return;
    if (mode === 'select') decide(chips.selected);
    else if (mode === 'match') decide(match.pairs);
  };

  const keys: KeyMap = {
    s: () => {
      if (locked) return;
      decide('skip');
    },
    n: (event) => {
      if (introOpen || flow.targetReached) return;
      event.preventDefault();
      flow.openNote();
    },
    '?': () => {
      if (introOpen) onCloseIntro();
      else onOpenIntro();
    },
    Enter: (event) => {
      if (event.shiftKey) return;
      // The interstitial owns Enter while it is up: keep going. The intro
      // sheet sits above it, so an open sheet keeps its own Enter.
      if (flow.targetReached && !introOpen) {
        event.preventDefault();
        flow.acknowledgeTarget();
        return;
      }
      // The note field handles its own Enter and never sends from it; a
      // focused button in the sheet (Send, after Enter finished typing) does
      // what it says, and nothing else does it too.
      const target = event.target;
      if (event.defaultPrevented || typingNote() || (target instanceof HTMLElement && target.closest('.rv-sheet') !== null)) {
        return;
      }
      if (locked) return;
      // Otherwise Enter confirms a built-up answer -- and does nothing at all
      // in the one-gesture modes, where there is nothing to confirm.
      if (mode === 'select' || mode === 'match') {
        event.preventDefault();
        submitDraft();
      }
    },
    Escape: () => {
      if (introOpen) {
        onCloseIntro();
        return;
      }
      if (flow.noteOpen) flow.cancelNote();
    },
  };

  if (twoWay) {
    keys['ArrowLeft'] = (event) => {
      if (locked) return;
      event.preventDefault();
      decide(left);
    };
    keys['ArrowRight'] = (event) => {
      if (locked) return;
      event.preventDefault();
      decide(right);
    };
  }

  if (mode === 'choose' || mode === 'select') {
    options.forEach((option, index) => {
      const key = keyForIndex(index);
      if (key === null) return;
      keys[key] = (event) => {
        if (locked || controlsDisabled || typingNote()) return;
        event.preventDefault();
        if (mode === 'choose') decide(option.id);
        else chips.toggle(option.id);
      };
    });
  }

  // An open light box owns the keyboard: Escape closes it and nothing else
  // (plan-lightbox §4 step 5).
  const lightboxOpen = useLightboxOpen();
  useKeys(keys, !lightboxOpen);

  // A polite word for each verdict and where the reviewer now is (§5.5).
  const [spoken, setSpoken] = useState('');
  const { judged, total, target } = flow.progress;
  const heard = useRef(0);
  useEffect(() => {
    // Only when a new verdict lands, not when an undo uncovers an older one.
    if (flow.recent === null || flow.recent.seq <= heard.current) return;
    heard.current = flow.recent.seq;
    setSpoken(`${verdictWord(flow.recent.verdict)}. Card ${Math.min(judged + 1, total)} of ${total}.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow.recent?.seq]);
  useEffect(() => {
    if (flow.undone === null) return;
    setSpoken(`Undone. Card ${Math.min(judged + 1, total)} of ${total}.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow.undone?.seq]);

  const { text, percent, suffix } = progressLabel(flow.progress);
  const matchTotal = card === null ? 0 : card.items.filter((i) => i.side === 'left').length;
  const swipe = swipeable(mode, card) && !flow.targetReached;
  const prompt = card?.prompt ?? meta.prompt ?? null;

  const body = (c: ReviewerCard, role: 'under' | 'top' | 'leaving') => {
    const live = role === 'top';
    // Behind the stack only the look matters: a player there would start
    // playing (with sound) under the card being judged.
    if (role === 'under' && c.items.some((i) => i.kind === 'video' || i.kind === 'audio')) return null;
    if (mode === 'match') {
      return (
        <div className="rv-scroll">
          <MatchBoard
            items={c.items}
            active={live ? match.activeLeft : null}
            badgesFor={live ? match.badgesFor : () => []}
            onTapLeft={match.tapLeft}
            onTapRight={match.tapRight}
            disabled={!live || controlsDisabled}
          />
        </div>
      );
    }
    if (mode === 'choose' || mode === 'select') {
      const opts = c.options ?? meta.options ?? [];
      return (
        <div className="rv-scroll rv-answer">
          <div className="rv-answer-media">
            <Media card={c} mode={mode} fit />
          </div>
          <Chips
            options={opts}
            selected={live && mode === 'select' ? chips.selected : []}
            disabled={!live || controlsDisabled}
            multiple={mode === 'select'}
            onPick={(id) => (mode === 'choose' ? decide(id) : chips.toggle(id))}
          />
        </div>
      );
    }
    return (
      <Media
        card={c}
        mode={mode}
        fit
        {...(pair && live && !controlsDisabled ? { onPick: (v: 'a' | 'b') => void decide(v) } : {})}
      />
    );
  };

  const empty = flow.loading ? <p className="muted">Loading…</p> : null;

  return (
    <main className={`screen rv rv-mode-${mode}${pair && !swipe ? ' rv-pair-stacked' : ''}`}>
      <div className="rv-progress" aria-hidden="true">
        <i style={{ width: `${percent}%` }} />
      </div>
      <header className="rv-head">
        <span className="rv-title">{meta.title}</span>
        <span className="rv-count">
          {text}
          {suffix ? <span className="progress-total">{suffix}</span> : null}
        </span>
        <button
          type="button"
          className="rv-help"
          onClick={onOpenIntro}
          aria-label="Show the instructions again"
          title="Instructions (?)"
        >
          ?
        </button>
      </header>

      <Prompt text={flow.targetReached ? null : prompt} />

      <section className="rv-stage">
        {flow.targetReached ? (
          <div className="rv-card is-top rv-card-message" role="group" aria-label="Target reached">
            <div className="rv-message">
              <span className="rv-message-icon">
                <IconCheck />
              </span>
              <p className="target-hit-copy">{`That's ${target ?? judged}. Thank you.`}</p>
              <p className="target-hit-count">{judged === 1 ? '1 judged' : `${judged} judged`}</p>
              <div className="target-hit-actions">
                <button type="button" className="btn btn-primary" onClick={flow.acknowledgeTarget} autoFocus>
                  Keep going
                </button>
                <button type="button" className="btn btn-quiet" onClick={flow.stopAtTarget}>
                  I&rsquo;m done
                </button>
              </div>
            </div>
          </div>
        ) : (
          <Stack
            mode={mode}
            card={card}
            upcoming={flow.upcoming}
            recent={flow.recent}
            undone={flow.undone}
            pending={flow.pending}
            swipe={swipe}
            stamps={pair ? ['A', 'B'] : ['Reject', 'Accept']}
            onSwipe={(direction) => decide(direction < 0 ? left : right)}
            body={body}
            empty={empty}
            nudge={nudge && swipe}
            onNudged={onNudged}
          />
        )}
        {nudge && swipe && !flow.targetReached ? (
          <p className="rv-hint" aria-hidden="true">
            Swipe, or tap the buttons
          </p>
        ) : null}
      </section>

      <div className="rv-below">
        {flow.canAddNote && !flow.noteOpen && !flow.targetReached ? (
          <button
            type="button"
            className={`rv-addnote${flow.noteText.trim() === '' ? '' : ' has-note'}`}
            onClick={flow.openNote}
            disabled={card === null}
          >
            <IconPencil />
            {flow.noteText.trim() === '' ? (
              'Add a note'
            ) : (
              // A hidden note is still armed, so it stays in sight (plan-note §4.3).
              <>
                <span className="rv-addnote-text">{`“${flow.noteText.trim()}”`}</span>
                <span className="rv-addnote-edit">· edit</span>
              </>
            )}
          </button>
        ) : null}
        {/* A docked card is a decision in progress: the last one's word would talk over it. */}
        {flow.noteGating || flow.targetReached ? null : undoControl}
      </div>

      {flow.noteOpen && !flow.targetReached ? <NoteSheet flow={flow} noteRef={noteRef} /> : null}

      {flow.noteGating ? null : (
        <ControlsBar
          mode={mode}
          disabled={controlsDisabled}
          onChoose={(verdict) => void decide(verdict)}
          selectCount={chips.selected.length}
          onSelectDone={submitDraft}
          matchPlaced={match.placed}
          matchTotal={matchTotal}
          onMatchDone={submitDraft}
        />
      )}

      <div className="visually-hidden" aria-live="polite">
        {spoken}
      </div>
    </main>
  );
}
