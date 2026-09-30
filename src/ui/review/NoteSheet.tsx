/**
 * The note (plan-queue-ui §4.5, §5.3; plan-note §4): a bottom sheet with a
 * grab handle, under the card rather than over it, so the reviewer keeps
 * seeing what they are explaining. When it gates a verdict it takes the
 * controls' place -- Send, Skip note (on_reject) and Cancel are the only ways
 * on -- and when it is an optional note it sits above the controls, riding
 * along with the next verdict.
 *
 * The keyboard's key only types (plan-note §4.1). `Enter` in the field
 * finishes typing: the phone's keyboard goes down and focus moves to the
 * sheet's primary button (Send when the note is gating, Hide when it is
 * not), so a second `Enter` is a deliberate press of a button the reviewer
 * can see. `Shift+Enter` is a newline. `Ctrl+Enter` (`⌘+Enter` on a Mac)
 * sends from inside the field, and Send wears that chord as a keycap.
 * `enterkeyhint="done"` makes the phone label the key for what it does.
 *
 * Send wears the verdict it sends: the ✕ and red for a reject, the ✓ and
 * green for an accept, the ↷ for a skip. The button that throws the card
 * looks like the one that would have.
 */
import { useEffect, useRef } from 'react';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import type { Verdict } from '../../core/model.js';
import type { JudgeFlow } from '../useJudgeFlow.js';
import { IconAccept, IconReject, IconSkip } from './icons.js';

function isMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

/** The Send button's tone and glyph for the verdict it sends. */
function sendLook(verdict: Verdict | null): { tone: string; icon: ReactNode } {
  if (verdict === 'reject') return { tone: 'reject', icon: <IconReject /> };
  if (verdict === 'accept') return { tone: 'accept', icon: <IconAccept /> };
  if (verdict === 'skip') return { tone: 'skip', icon: <IconSkip /> };
  return { tone: 'neutral', icon: null };
}

export function NoteSheet({ flow, noteRef }: { flow: JudgeFlow; noteRef: RefObject<HTMLTextAreaElement | null> }) {
  const empty = flow.noteText.trim() === '';
  const primary = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    noteRef.current?.focus({ preventScroll: true });
  }, [noteRef, flow.noteGating]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter' || event.shiftKey || event.altKey) return;
    // The window's key map never sees Enter from the field.
    event.preventDefault();
    event.stopPropagation();
    if ((event.ctrlKey || event.metaKey) && flow.noteGating) {
      flow.sendNote();
      return;
    }
    // Finish typing: keyboard down, focus on the button that acts.
    event.currentTarget.blur();
    primary.current?.focus({ preventScroll: true });
  };

  const { tone, icon } = sendLook(flow.pending);
  const chord = isMac() ? '⌘ Enter' : 'Ctrl Enter';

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
        enterKeyHint="done"
        value={flow.noteText}
        placeholder={flow.noteGating ? '' : 'Sent with your next choice'}
        onChange={(event) => flow.setNoteText(event.target.value)}
        onKeyDown={onKeyDown}
        disabled={flow.busy}
      />
      <div className="note-actions">
        {flow.noteGating ? (
          <>
            <button
              ref={primary}
              type="button"
              className={`btn btn-primary btn-send btn-send-${tone}`}
              onClick={flow.sendNote}
              disabled={flow.busy || (flow.noteRequired && empty)}
              aria-keyshortcuts={isMac() ? 'Meta+Enter' : 'Control+Enter'}
            >
              {icon}
              Send
              <kbd className="rv-keycap rv-keycap-inline" aria-hidden="true">
                {chord}
              </kbd>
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
          <button ref={primary} type="button" className="btn btn-quiet" onClick={flow.cancelNote} disabled={flow.busy}>
            Hide
          </button>
        )}
      </div>
    </section>
  );
}
