/**
 * What the demo deck's readback must say, made by the product's own
 * `labelsJsonl` and `summarizeCard` straight from `src/` -- the gates compare
 * the page against these, not against a copy of the format.
 */
import { summarizeCard } from '../../src/core/consensus.ts';
import { labelsJsonl } from '../../src/core/results/labels.ts';

export const REFS = ['mira-01.png', 'mira-02.png', 'blurb-03.txt', 'mira-04.png', 'survey-1'];

/** `verdicts`: { ref: 'accept' | 'reject' | ['reject', 'a note'] }, for the refs judged so far. */
export function expectedLines(verdicts) {
  const cards = REFS.map((ref) => {
    const v = verdicts[ref];
    const judgments = v === undefined ? [] : [{ verdict: Array.isArray(v) ? v[0] : v, note: Array.isArray(v) ? v[1] : null }];
    return { ref, label: null, judgments, summary: summarizeCard('single', judgments) };
  });
  const lines = labelsJsonl({ queue: { mode: 'single' }, cards }).trimEnd().split('\n');
  return REFS.flatMap((ref, i) => (verdicts[ref] === undefined ? [] : [lines[i]]));
}
