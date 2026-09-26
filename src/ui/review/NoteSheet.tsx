/**
 * The note (plan-queue-ui §4.5, §5.3): a bottom sheet with a grab handle,
 * under the card rather than over it, so the reviewer keeps seeing what they
 * are explaining. When it gates a verdict it takes the controls' place --
 * Send, Skip note (on_reject) and Cancel are the only ways on -- and when it
 * is an optional note it sits above the controls, riding along with the next
 * verdict.
 */
import { useEffect } from 'react';
import type { RefObject } from 'react';
import type { JudgeFlow } from '../useJudgeFlow.js';

export function NoteSheet({ flow, noteRef }: { flow: JudgeFlow; noteRef: RefObject<HTMLTextAreaElement | null> }) {
  const empty = flow.noteText.trim() === '';

  useEffect(() => {
    noteRef.current?.focus({ preventScroll: true });
  }, [noteRef, flow.noteGating]);

  return (
    <section className={`rv-sheet${flow.noteGating ? ' gating' : ''}`} aria-label="Note">
      <div className="rv-grab" aria-hidden="true" />
      <label className="note-label" htmlFor="note-field">
        {flow.noteLabel}
      </label>
      <textarea
        id="note-field"
        ref={noteRef}
        className="note-field"
        rows={1}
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
              disabled={flow.busy || (flow.noteRequired && empty)}
            >
              Send
            </button>
            {flow.noteRequired ? null : (
              <button type="button" className="btn" onClick={flow.skipNote} disabled={flow.busy}>
                Skip note
              </button>
            )}
            <button type="button" className="btn btn-quiet" onClick={flow.cancelNote} disabled={flow.busy}>
              Cancel
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-quiet" onClick={flow.cancelNote} disabled={flow.busy}>
            Hide
          </button>
        )}
      </div>
    </section>
  );
}
