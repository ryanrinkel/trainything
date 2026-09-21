/**
 * Review loop (design 7.2, plan-modes §3). One card fills the viewport;
 * nothing else competes for attention. Buttons and keyboard are both always
 * live -- buttons exist so nobody has to discover the keys.
 *
 * Five modes, one loop. What changes is the control under the media and what
 * counts as "answered":
 *
 *   single / pair   left = reject (A), right = accept (B) -- one gesture
 *   choose          a row of chips; 1-9 and 0, or a tap -- one gesture
 *   select          the same chips, toggling; Done (n) or None of these
 *   match           two columns; tap a line, tap a name; Done (k of n)
 *
 * Everywhere: S = skip, N = open a note, Enter = send the note (Shift+Enter is
 * a newline), ? = show the intro again, Escape = close the intro or the note.
 * In select and match Enter is Done when the caret is not in the note field --
 * the confirm the CAPTCHA precedent asks for.
 *
 * When the soft target is crossed an interstitial takes the card's place for
 * one beat -- Enter, or Keep going, and the card that was already loaded is
 * back. Verdict keys are ignored while it stands, so nobody judges the card
 * they cannot see.
 */
import { useEffect, useRef } from 'react';
import type { ReviewerQueueMeta, Verdict } from '../../core/model.js';
import { Chips, keyForIndex } from '../controls/Chips.js';
import { MatchBoard } from '../controls/MatchBoard.js';
import { Media } from '../media/Media.js';
import { progressLabel } from '../progress.js';
import { useChipSelection, useMatchSelection } from '../useSelection.js';
import { useKeys } from '../useKeys.js';
import type { JudgeFlow } from '../useJudgeFlow.js';
import type { KeyMap } from '../useKeys.js';

export function Review({
  meta,
  flow,
  introOpen,
  onOpenIntro,
  onCloseIntro,
}: {
  meta: ReviewerQueueMeta;
  flow: JudgeFlow;
  introOpen: boolean;
  onOpenIntro: () => void;
  onCloseIntro: () => void;
}) {
  const noteRef = useRef<HTMLTextAreaElement | null>(null);
  const mode = meta.mode;
  const pair = mode === 'pair';
  const twoWay = mode === 'single' || mode === 'pair';
  const left: Verdict = pair ? 'a' : 'reject';
  const right: Verdict = pair ? 'b' : 'accept';
  const card = flow.card;

  // The server has already resolved the card's list against the queue's; the
  // queue's own list is the fallback for the beat before the first card lands.
  const options = card?.options ?? meta.options ?? [];
  const chips = useChipSelection(card?.id ?? null);
  const match = useMatchSelection(card?.id ?? null);

  useEffect(() => {
    if (flow.noteOpen) noteRef.current?.focus();
  }, [flow.noteOpen, card?.id]);

  const locked = introOpen || flow.noteGating || flow.targetReached;
  const controlsDisabled = flow.busy || card === null || flow.noteGating || flow.targetReached;
  const typingNote = (): boolean => document.activeElement === noteRef.current;

  /** select and match: send the draft the reviewer has been building. */
  const submitDraft = (): void => {
    if (controlsDisabled) return;
    if (mode === 'select') flow.choose(chips.selected);
    else if (mode === 'match') flow.choose(match.pairs);
  };

  const keys: KeyMap = {
    s: () => {
      if (locked) return;
      flow.choose('skip');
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
      // The note field submits the note; Shift+Enter stays a newline.
      if (typingNote()) {
        event.preventDefault();
        flow.sendNote();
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
      flow.choose(left);
    };
    keys['ArrowRight'] = (event) => {
      if (locked) return;
      event.preventDefault();
      flow.choose(right);
    };
  }

  if (mode === 'choose' || mode === 'select') {
    options.forEach((option, index) => {
      const key = keyForIndex(index);
      if (key === null) return;
      keys[key] = (event) => {
        if (locked || controlsDisabled || typingNote()) return;
        event.preventDefault();
        if (mode === 'choose') flow.choose(option.id);
        else chips.toggle(option.id);
      };
    });
  }

  useKeys(keys);

  const { judged, target } = flow.progress;
  const { text, percent, suffix } = progressLabel(flow.progress);
  const noteEmpty = flow.noteText.trim() === '';
  const matchTotal = card === null ? 0 : card.items.filter((i) => i.side === 'left').length;

  return (
    <main className="screen review">
      <header className="topbar">
        <div className="progress">
          <div className="progress-text">
            {text}
            {suffix ? <span className="progress-total">{suffix}</span> : null}
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${percent}%` }} />
          </div>
        </div>
        <button
          type="button"
          className="btn btn-icon"
          onClick={onOpenIntro}
          aria-label="Show the instructions again"
          title="Instructions (?)"
        >
          ?
        </button>
      </header>

      <section className="card">
        {flow.targetReached ? (
          <div className="target-hit" role="group" aria-label="Target reached">
            <p className="target-hit-copy">{`That's ${target ?? judged}. Thank you.`}</p>
            <p className="target-hit-count">{judged === 1 ? '1 judged' : `${judged} judged`}</p>
            <div className="target-hit-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={flow.acknowledgeTarget}
                autoFocus
              >
                Keep going
              </button>
              <button type="button" className="btn btn-quiet" onClick={flow.stopAtTarget}>
                I&rsquo;m done
              </button>
            </div>
          </div>
        ) : card === null ? (
          <p className="muted">{flow.loading ? 'Loading...' : ''}</p>
        ) : (
          <>
            {card.label ? <h2 className="card-label">{card.label}</h2> : null}
            {card.prompt ? <p className="prompt">{card.prompt}</p> : null}
            {mode === 'match' ? (
              <MatchBoard
                items={card.items}
                active={match.activeLeft}
                badgesFor={match.badgesFor}
                onTapLeft={match.tapLeft}
                onTapRight={match.tapRight}
                disabled={controlsDisabled}
              />
            ) : (
              <Media card={card} mode={mode} />
            )}
            {mode === 'choose' || mode === 'select' ? (
              <Chips
                options={options}
                selected={mode === 'select' ? chips.selected : []}
                disabled={controlsDisabled}
                multiple={mode === 'select'}
                onPick={(id) => (mode === 'choose' ? flow.choose(id) : chips.toggle(id))}
              />
            ) : null}
            {flow.canAddNote && !flow.noteOpen ? (
              <button type="button" className="btn btn-quiet btn-addnote" onClick={flow.openNote}>
                Add a note
              </button>
            ) : null}
          </>
        )}
      </section>

      {flow.noteOpen && !flow.targetReached ? (
        <section className={`note${flow.noteGating ? ' note-gating' : ''}`}>
          <label className="note-label" htmlFor="note-field">
            {flow.noteLabel}
          </label>
          <textarea
            id="note-field"
            ref={noteRef}
            className="note-field"
            rows={3}
            value={flow.noteText}
            placeholder={flow.noteGating ? '' : 'Sent with your next choice'}
            onChange={(event) => flow.setNoteText(event.target.value)}
            disabled={flow.busy}
          />
          <div className="note-actions">
            {flow.noteGating ? (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={flow.sendNote}
                  disabled={flow.busy || (flow.noteRequired && noteEmpty)}
                >
                  Send
                </button>
                {flow.noteRequired ? (
                  <button type="button" className="btn btn-quiet" onClick={flow.cancelNote} disabled={flow.busy}>
                    Cancel
                  </button>
                ) : (
                  <button type="button" className="btn btn-quiet" onClick={flow.skipNote} disabled={flow.busy}>
                    Skip note
                  </button>
                )}
              </>
            ) : (
              <button type="button" className="btn btn-quiet" onClick={flow.cancelNote} disabled={flow.busy}>
                Hide
              </button>
            )}
          </div>
        </section>
      ) : null}

      <footer className="controls">
        {twoWay ? (
          <>
            <button
              type="button"
              className="btn btn-verdict btn-reject"
              onClick={() => flow.choose(left)}
              disabled={controlsDisabled}
            >
              {pair ? 'A' : 'Reject'}
            </button>
            <button
              type="button"
              className="btn btn-skip"
              onClick={() => flow.choose('skip')}
              disabled={controlsDisabled}
            >
              Skip
            </button>
            <button
              type="button"
              className="btn btn-verdict btn-accept"
              onClick={() => flow.choose(right)}
              disabled={controlsDisabled}
            >
              {pair ? 'B' : 'Accept'}
            </button>
          </>
        ) : mode === 'choose' ? (
          <button
            type="button"
            className="btn btn-skip btn-wide"
            onClick={() => flow.choose('skip')}
            disabled={controlsDisabled}
          >
            Skip
          </button>
        ) : mode === 'select' ? (
          <>
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => flow.choose([])}
              disabled={controlsDisabled}
            >
              None of these
            </button>
            <button
              type="button"
              className="btn btn-skip"
              onClick={() => flow.choose('skip')}
              disabled={controlsDisabled}
            >
              Skip
            </button>
            <button
              type="button"
              className="btn btn-primary btn-done"
              onClick={submitDraft}
              disabled={controlsDisabled || chips.selected.length === 0}
            >
              {`Done (${chips.selected.length})`}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn btn-skip"
              onClick={() => flow.choose('skip')}
              disabled={controlsDisabled}
            >
              Skip
            </button>
            <button
              type="button"
              className="btn btn-primary btn-done"
              onClick={submitDraft}
              disabled={controlsDisabled}
            >
              {`Done (${match.placed} of ${matchTotal} placed)`}
            </button>
          </>
        )}
      </footer>
    </main>
  );
}
