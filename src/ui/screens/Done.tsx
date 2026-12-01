/**
 * Done (design 7.5). Say why the loop ended, in the reviewer's terms, and show
 * what they did.
 *
 * Four of the five reasons come from the server. The fifth, `target`, never
 * leaves the browser: it is the reviewer stopping at their own soft goal while
 * the queue still has cards, so it is the one ending that offers a way back.
 */
import type { ReactNode } from 'react';
import type { DoneReason } from '../../core/model.js';
import { IconCheck } from '../review/icons.js';
import { IntroBody } from './Intro.js';

/** A server reason, or the local "I stopped at my target". */
export type DoneView = DoneReason | 'target';

const COPY: Record<DoneReason, string> = {
  seen_all: "You’ve seen everything — thanks.",
  min_reviews: 'This queue has all the reviews it needs — thanks.',
  closed: 'This queue was closed by its owner.',
  deadline: "This queue’s deadline has passed.",
};

export function Done({
  reason,
  judged,
  title,
  outro = null,
  onKeepGoing,
  undo,
}: {
  reason: DoneView;
  judged: number;
  title: string;
  /**
   * The owner's sign-off. It takes the place of the stock thank-you when the
   * reviewer finished; a closed or expired queue keeps its own explanation.
   */
  outro?: string | null;
  /** only for `target`: back into the loop, no request */
  onKeepGoing?: (() => void) | undefined;
  /** the undo control: the last card can be taken back from here too */
  undo?: ReactNode;
}) {
  const finished = reason === 'seen_all' || reason === 'min_reviews';
  return (
    <main className="screen done">
      <div className="done-inner rv-surface">
        <span className="rv-message-icon">
          <IconCheck />
        </span>
        <h1 className="title">{title}</h1>

        {reason === 'target' ? (
          <>
            <p className="done-copy">{`Thanks — ${judged} judged.`}</p>
            {onKeepGoing ? (
              <button type="button" className="btn btn-quiet done-resume" onClick={onKeepGoing}>
                Actually, keep going
              </button>
            ) : null}
          </>
        ) : (
          <>
            {outro && finished ? <IntroBody intro={outro} /> : <p className="done-copy">{COPY[reason]}</p>}
            <p className="done-count">{judged === 1 ? '1 judged' : `${judged} judged`}</p>
          </>
        )}

        <p className="muted">You can close this page.</p>
        {undo ? <div className="done-undo">{undo}</div> : null}
      </div>
    </main>
  );
}
