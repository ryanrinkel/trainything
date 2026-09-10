/**
 * Done (design 7.5). Say why the loop ended, in the reviewer's terms, and show
 * what they did.
 */
import type { DoneReason } from '../../core/model.js';

const COPY: Record<DoneReason, string> = {
  seen_all: "You’ve seen everything — thanks.",
  min_reviews: 'This queue has all the reviews it needs — thanks.',
  closed: 'This queue was closed by its owner.',
  deadline: "This queue’s deadline has passed.",
};

export function Done({ reason, judged, title }: { reason: DoneReason; judged: number; title: string }) {
  return (
    <main className="screen done">
      <div className="done-inner">
        <h1 className="title">{title}</h1>
        <p className="done-copy">{COPY[reason]}</p>
        <p className="done-count">{judged === 1 ? '1 judged' : `${judged} judged`}</p>
        <p className="muted">You can close this page.</p>
      </div>
    </main>
  );
}
