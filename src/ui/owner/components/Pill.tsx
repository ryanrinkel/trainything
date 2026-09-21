/**
 * The small coloured words (plan §12 D1, D3): a queue's status, a card's
 * consensus and a judgment's verdict. Colour repeats what the word already
 * says, so nothing depends on seeing it.
 *
 * "done" is not a stored status: an open queue whose progress says done has
 * met its completion rule and is waiting for the owner (design §8.8).
 */
import type { CardSummary, QueueStatus, Verdict } from '../../../core/model.js';
import { consensusLabel, verdictLabel } from '../results.js';

export function StatusPill({ status, done }: { status: QueueStatus; done: boolean }) {
  if (status === 'closed') return <span className="o-pill o-pill-closed">closed</span>;
  if (done) return <span className="o-pill o-pill-done">done</span>;
  return <span className="o-pill o-pill-open">open</span>;
}

/**
 * The colour class is only meaningful for the five fixed verdicts; an option id
 * or a list gets the neutral pill, and the word inside it carries the meaning.
 */
function toneFor(verdict: Verdict | 'contested' | null): string {
  if (verdict === null) return 'none';
  if (typeof verdict !== 'string') return 'set';
  return ['accept', 'reject', 'skip', 'a', 'b', 'contested'].includes(verdict) ? verdict : 'set';
}

export function VerdictPill({ verdict, labels }: { verdict: Verdict; labels?: ReadonlyMap<string, string> }) {
  return <span className={`o-pill o-pill-${toneFor(verdict)}`}>{verdictLabel(verdict, labels)}</span>;
}

export function ConsensusPill({
  consensus,
  labels,
}: {
  consensus: CardSummary['consensus'];
  labels?: ReadonlyMap<string, string>;
}) {
  return <span className={`o-pill o-pill-${toneFor(consensus)}`}>{consensusLabel(consensus, labels)}</span>;
}
