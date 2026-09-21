/**
 * The small coloured words (plan §12 D1, D3): a queue's status, a card's
 * consensus and a judgment's verdict. Colour repeats what the word already
 * says, so nothing depends on seeing it.
 *
 * "done" is not a stored status: an open queue whose progress says done has
 * met its completion rule and is waiting for the owner (design §8.8).
 */
import type { QueueStatus, Verdict } from '../../../core/model.js';
import { consensusLabel, verdictLabel } from '../results.js';

export function StatusPill({ status, done }: { status: QueueStatus; done: boolean }) {
  if (status === 'closed') return <span className="o-pill o-pill-closed">closed</span>;
  if (done) return <span className="o-pill o-pill-done">done</span>;
  return <span className="o-pill o-pill-open">open</span>;
}

export function VerdictPill({ verdict }: { verdict: Verdict }) {
  return <span className={`o-pill o-pill-${verdict}`}>{verdictLabel(verdict)}</span>;
}

export function ConsensusPill({ consensus }: { consensus: 'accept' | 'reject' | 'a' | 'b' | 'contested' | null }) {
  const label = consensusLabel(consensus);
  return <span className={`o-pill o-pill-${consensus ?? 'none'}`}>{label}</span>;
}
