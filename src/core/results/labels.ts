/**
 * labels.jsonl — one line per card, for filtering and pruning (design §10.2,
 * plan-modes §2.5).
 *
 *   jq 'select(.verdict=="reject") | .ref' labels.jsonl        # single
 *   jq 'select(.verdict=="angry")  | .ref' labels.jsonl        # choose
 *
 * Field order matches the LabelLine interface and is part of the format: these
 * files get read by eye as often as by jq. Which fields appear follows the
 * mode — the five yes/no tallies mean nothing on a choose card, and `counts`
 * means nothing on a single one — but `ref`, `label`, `verdict`, `n`,
 * `contested` and `notes` are on every line whatever the mode.
 *
 * `label` is the propose-then-verify seam: a `single` queue that asked "is that
 * what Peter is feeling?" carries the model's pick as the card's label, so the
 * corrected dataset is one file, not a join back through results.json.
 */
import type { LabelLine, ResultsDocument } from '../model.js';

export function toLabels(doc: ResultsDocument): LabelLine[] {
  const twoWay = doc.queue.mode === 'single' || doc.queue.mode === 'pair';

  return doc.cards.map((card) => {
    const s = card.summary;
    // A card nobody judged and a card everybody skipped both come out
    // "unjudged" — there is no verdict to act on. `n` tells the two apart, and
    // in the two-way modes so does `skip`.
    const verdict: LabelLine['verdict'] = s.consensus ?? 'unjudged';

    // Built in one literal, in interface order: the key order is the format.
    return {
      ref: card.ref,
      label: card.label,
      verdict,
      ...(twoWay ? { accept: s.accept, reject: s.reject, skip: s.skip } : { counts: s.counts }),
      n: s.n,
      contested: s.contested,
      notes: card.judgments
        .map((j) => j.note)
        .filter((note): note is string => note !== null && note.trim() !== ''),
    };
  });
}

export function labelsJsonl(doc: ResultsDocument): string {
  return toLabels(doc)
    .map((line) => `${JSON.stringify(line)}\n`)
    .join('');
}
