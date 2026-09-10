/**
 * labels.jsonl — one line per card, for filtering and pruning (design §10.2).
 *
 *   jq 'select(.verdict=="reject") | .ref' labels.jsonl
 *
 * Field order matches the LabelLine interface and is part of the format: these
 * files get read by eye as often as by jq.
 */
import type { LabelLine, ResultsDocument } from '../model.js';

export function toLabels(doc: ResultsDocument): LabelLine[] {
  return doc.cards.map((card) => {
    const s = card.summary;
    // A card nobody judged and a card everybody skipped are both "unjudged" —
    // there is no verdict to act on. `skip` and `n` tell the two apart.
    const verdict: LabelLine['verdict'] = s.contested
      ? 'contested'
      : s.consensus === null || s.consensus === 'contested'
        ? 'unjudged'
        : s.consensus;
    return {
      ref: card.ref,
      verdict,
      accept: s.accept,
      reject: s.reject,
      skip: s.skip,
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
