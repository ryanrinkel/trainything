/**
 * preferences.jsonl — pair mode only, in the shape DPO-style trainers expect
 * (design §10.3). One line per pair with a consensus winner.
 *
 * `chosen` / `rejected` carry ref, src and text so a consumer can rebuild the
 * pair without going back to results.json.
 */
import type { PreferenceLine, ResultsCard, ResultsDocument, ResultsItem } from '../model.js';

export interface PreferenceOptions {
  /** Include contested pairs (design §10.3's `--include-contested`). */
  includeContested?: boolean;
}

function side(item: ResultsItem): PreferenceLine['chosen'] {
  return { ref: item.ref, src: item.src, text: item.text };
}

function lineFor(card: ResultsCard, chosen: ResultsItem, rejected: ResultsItem, contested: boolean): PreferenceLine {
  const line: PreferenceLine = {
    ref: card.ref,
    prompt: card.prompt,
    chosen: side(chosen),
    rejected: side(rejected),
    agreement: card.summary.agreement,
    n: card.summary.n,
  };
  if (contested) line.contested = true;
  return line;
}

export function toPreferences(doc: ResultsDocument, opts?: PreferenceOptions): PreferenceLine[] {
  if (doc.queue.mode !== 'pair') return [];

  const lines: PreferenceLine[] = [];
  for (const card of doc.cards) {
    // Nothing but skips (or nothing at all) is not a preference.
    if (card.summary.n === 0) continue;
    const a = card.items[0];
    const b = card.items[1];
    if (a === undefined || b === undefined) continue;

    if (card.summary.contested) {
      // Contested pairs have no winner. When asked for anyway they go out
      // A-as-chosen — an ARBITRARY order, which is exactly why the line
      // carries `contested: true` for the consumer to branch on.
      if (opts?.includeContested === true) lines.push(lineFor(card, a, b, true));
      continue;
    }

    if (card.summary.consensus === 'a') lines.push(lineFor(card, a, b, false));
    else if (card.summary.consensus === 'b') lines.push(lineFor(card, b, a, false));
  }
  return lines;
}

export function preferencesJsonl(doc: ResultsDocument, opts?: PreferenceOptions): string {
  return toPreferences(doc, opts)
    .map((line) => `${JSON.stringify(line)}\n`)
    .join('');
}
