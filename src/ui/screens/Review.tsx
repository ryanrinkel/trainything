/**
 * Review loop (design 7.2). One card fills the viewport; nothing else competes
 * for attention. Buttons and keyboard are both always live -- buttons exist so
 * nobody has to discover the keys.
 *
 * Keyboard: left = reject (A in pair mode), right = accept (B), S = skip,
 * N = open a note, Enter = send the note (Shift+Enter is a newline),
 * ? = show the intro again, Escape = close the intro or the note.
 *
 * When the soft target is crossed an interstitial takes the card's place for
 * one beat -- Enter, or Keep going, and the card that was already loaded is
 * back. Verdict keys are ignored while it stands, so nobody judges the card
 * they cannot see.
 */
import { useEffect, useRef } from 'react';
import type { ReviewerQueueMeta, Verdict } from '../../core/model.js';
import { Media } from '../media/Media.js';
import { progressLabel } from '../progress.js';
import { useKeys } from '../useKeys.js';
import type { JudgeFlow } from '../useJudgeFlow.js';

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
  const pair = meta.mode === 'pair';
  const left: Verdict = pair ? 'a' : 'reject';
  const right: Verdict = pair ? 'b' : 'accept';
  const card = flow.card;

  useEffect(() => {
    if (flow.noteOpen) noteRef.current?.focus();
  }, [flow.noteOpen, card?.id]);

  const locked = introOpen || flow.noteGating || flow.targetReached;

  useKeys({
    ArrowLeft: (event) => {
      if (locked) return;
      event.preventDefault();
      flow.choose(left);
    },
    ArrowRight: (event) => {
      if (locked) return;
      event.preventDefault();
      flow.choose(right);
    },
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
      // Otherwise only the note field submits on Enter; Shift+Enter stays a newline.
      if (document.activeElement !== noteRef.current) return;
      event.preventDefault();
      flow.sendNote();
    },
    Escape: () => {
      if (introOpen) {
        onCloseIntro();
        return;
      }
      if (flow.noteOpen) flow.cancelNote();
    },
  });

  const { judged, target } = flow.progress;
  const { text, percent, suffix } = progressLabel(flow.progress);
  const controlsDisabled = flow.busy || card === null || flow.noteGating || flow.targetReached;
  const noteEmpty = flow.noteText.trim() === '';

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
            <Media card={card} mode={meta.mode} />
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
      </footer>
    </main>
  );
}
