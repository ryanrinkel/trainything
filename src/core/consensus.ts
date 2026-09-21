/**
 * Consensus: the one documented rule for turning a card's judgments into a
 * verdict (design §10.1, §12; plan-modes §2.4).
 *
 *   majority of non-skip verdicts · tie → contested · n = 1 → that verdict
 *
 * Five modes read that one rule five ways, and each reading is spelled out
 * below rather than folded into a clever generalisation: what "majority" means
 * for a set of tags is a product decision, not an algebra.
 *
 * Nothing here resolves disagreement; it only describes it. Consumers can
 * apply their own rule from the raw counts, which is why every count survives
 * into the results document.
 *
 * Pure: no I/O, no clock.
 */
import type { CardSummary, Judgment, Mode, Verdict } from './model.js';

/** Judgment shape this module needs — a verdict and nothing else. */
type VerdictOnly = Pick<Judgment, 'verdict'>;

/** 3 dp keeps `agreement` readable in JSON and stable across platforms. */
function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * A match pair as one countable key. Item refs on a match card may not contain
 * `>` (ingest rejects it), so the split back is unambiguous.
 */
export const PAIR_SEP = '>';

export function pairKey(left: string, right: string): string {
  return `${left}${PAIR_SEP}${right}`;
}

export function splitPairKey(key: string): [string, string] {
  const at = key.indexOf(PAIR_SEP);
  return at === -1 ? [key, ''] : [key.slice(0, at), key.slice(at + 1)];
}

/** A left item the reviewer left where it was. Never a real item ref: refs are non-empty. */
const UNMATCHED = '';

/** The shape every per-mode reading returns; the caller adds the five tallies. */
interface Reading {
  counts: Record<string, number>;
  consensus: Verdict | 'contested' | null;
  agreement: number;
  contested: boolean;
}

const EMPTY: Reading = { counts: {}, consensus: null, agreement: 0, contested: false };

/** single / pair: two named verdicts, majority wins, a tie is contested. */
function twoWay(left: number, leftVerdict: string, right: number, rightVerdict: string, n: number): Reading {
  if (n === 0) return EMPTY;
  if (left > right) return { counts: {}, consensus: leftVerdict, agreement: round3(left / n), contested: false };
  if (right > left) return { counts: {}, consensus: rightVerdict, agreement: round3(right / n), contested: false };
  // A tie is never silently broken (design §12): the card is contested and
  // agreement is the larger side over n — which, being a tie, is 0.5.
  return { counts: {}, consensus: 'contested', agreement: round3(left / n), contested: true };
}

/**
 * choose: plurality over option ids. A tie for first is contested, exactly as
 * a 2–2 accept/reject split is; `agreement` is the top count over n, so
 * "6 of 9 said happy" reads as 0.667 whatever the rest was.
 */
function chooseReading(verdicts: readonly Verdict[], n: number): Reading {
  const counts: Record<string, number> = {};
  for (const v of verdicts) {
    if (typeof v !== 'string') continue;
    counts[v] = (counts[v] ?? 0) + 1;
  }
  if (n === 0) return { ...EMPTY, counts };

  let top = 0;
  let winners: string[] = [];
  for (const [id, count] of Object.entries(counts)) {
    if (count > top) {
      top = count;
      winners = [id];
    } else if (count === top) {
      winners.push(id);
    }
  }
  const contested = winners.length > 1;
  return {
    counts,
    consensus: contested ? 'contested' : (winners[0] ?? null),
    agreement: round3(top / n),
    contested,
  };
}

/**
 * select: every option is its own yes/no question, so the majority rule is
 * applied to each one — an id a strict majority ticked is in the consensus
 * set, and an id sitting at exactly half is the multi-label equivalent of a
 * 2–2 split. `agreement` averages how lopsided each question was, so a card
 * where everyone ticked the same three tags scores 1 even though no single
 * tag was unanimous across the set.
 *
 * `[]` is a real answer ("none of these"): a card everybody left empty has no
 * counted options and agreement 1, not 0.
 */
function selectReading(verdicts: readonly Verdict[], n: number): Reading {
  const counts: Record<string, number> = {};
  for (const v of verdicts) {
    if (!Array.isArray(v)) continue;
    // A duplicate id inside one verdict is one reviewer, not two.
    for (const id of new Set(v.filter((e): e is string => typeof e === 'string'))) {
      counts[id] = (counts[id] ?? 0) + 1;
    }
  }
  if (n === 0) return { ...EMPTY, counts };

  const ids = Object.keys(counts);
  const consensus = ids.filter((id) => (counts[id] ?? 0) * 2 > n);
  const contested = ids.some((id) => (counts[id] ?? 0) * 2 === n);
  const agreement =
    ids.length === 0
      ? 1
      : ids.reduce((sum, id) => {
          const share = (counts[id] ?? 0) / n;
          return sum + Math.max(share, 1 - share);
        }, 0) / ids.length;

  return { counts, consensus, agreement: round3(agreement), contested };
}

/**
 * match: every left item is its own question — "which right item, if any?" —
 * and a pair a strict majority drew is in the consensus set. Leaving an item
 * unplaced is an answer like any other, which is what stops a card where one
 * reviewer placed everything and another placed nothing from reading as
 * agreement.
 */
function matchReading(verdicts: readonly Verdict[], n: number): Reading {
  const pairs = verdicts.filter((v): v is Array<[string, string]> => Array.isArray(v));

  const counts: Record<string, number> = {};
  const lefts: string[] = [];
  for (const verdict of pairs) {
    for (const entry of verdict) {
      if (!Array.isArray(entry)) continue;
      const [left, right] = entry;
      if (typeof left !== 'string' || typeof right !== 'string') continue;
      counts[pairKey(left, right)] = (counts[pairKey(left, right)] ?? 0) + 1;
      if (!lefts.includes(left)) lefts.push(left);
    }
  }
  if (n === 0) return { ...EMPTY, counts };

  // Per left item: what each reviewer said about it, `UNMATCHED` included.
  const answers = new Map<string, Map<string, number>>(lefts.map((left) => [left, new Map()]));
  for (const verdict of pairs) {
    const placed = new Map<string, string>();
    for (const entry of verdict) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string') {
        placed.set(entry[0], entry[1]);
      }
    }
    for (const left of lefts) {
      const tally = answers.get(left);
      if (tally === undefined) continue;
      const answer = placed.get(left) ?? UNMATCHED;
      tally.set(answer, (tally.get(answer) ?? 0) + 1);
    }
  }

  const consensus: Array<[string, string]> = [];
  for (const key of Object.keys(counts)) {
    if ((counts[key] ?? 0) * 2 > n) consensus.push(splitPairKey(key));
  }

  // Half the room drew a pair the other half did not, or two different right
  // items tied for first on one left item.
  let contested = Object.keys(counts).some((key) => (counts[key] ?? 0) * 2 === n);
  let agreementSum = 0;
  for (const tally of answers.values()) {
    let top = 0;
    let tiedRights = 0;
    for (const [answer, count] of tally) {
      if (count > top) {
        top = count;
        tiedRights = answer === UNMATCHED ? 0 : 1;
      } else if (count === top && answer !== UNMATCHED) {
        tiedRights++;
      }
    }
    if (tiedRights > 1) contested = true;
    agreementSum += top / n;
  }
  const agreement = lefts.length === 0 ? 1 : agreementSum / lefts.length;

  return { counts, consensus, agreement: round3(agreement), contested };
}

/**
 * Per-card counts, consensus, agreement and contested flag.
 *
 * `n` is the number of non-skip judgments: skips are data ("couldn't decide",
 * design §7.2) but they never vote. With n = 0 there is no consensus at all —
 * consensus `null`, agreement 0, contested false, in every mode.
 */
export function summarizeCard(mode: Mode, judgments: ReadonlyArray<VerdictOnly>): CardSummary {
  let accept = 0;
  let reject = 0;
  let skip = 0;
  let a = 0;
  let b = 0;

  for (const j of judgments) {
    if (j.verdict === 'accept') accept++;
    else if (j.verdict === 'reject') reject++;
    else if (j.verdict === 'skip') skip++;
    else if (j.verdict === 'a') a++;
    else if (j.verdict === 'b') b++;
  }

  // Only the literal string "skip" abstains; an empty array is "none of these"
  // in select and "nothing placed" in match, both of which are real answers.
  const n = judgments.length - skip;
  const voting = judgments.filter((j) => j.verdict !== 'skip').map((j) => j.verdict);

  let reading: Reading;
  switch (mode) {
    case 'single':
      reading = twoWay(accept, 'accept', reject, 'reject', n);
      break;
    case 'pair':
      reading = twoWay(a, 'a', b, 'b', n);
      break;
    case 'choose':
      reading = chooseReading(voting, n);
      break;
    case 'select':
      reading = selectReading(voting, n);
      break;
    case 'match':
      reading = matchReading(voting, n);
      break;
    default: {
      // An unknown mode must not silently summarise as "nobody agreed".
      const unreachable: never = mode;
      throw new Error(`summarizeCard: unknown mode ${String(unreachable)}`);
    }
  }

  return {
    accept,
    reject,
    skip,
    a,
    b,
    counts: reading.counts,
    n,
    consensus: reading.consensus,
    agreement: reading.agreement,
    contested: reading.contested,
  };
}

/**
 * How many of `cardIds` are contested. Cards with no judgments are not
 * contested. Used by `get_status` so an owner can see disagreement building up
 * before results are pulled (design §8.4).
 */
export function contestedCount(
  mode: Mode,
  cardIds: ReadonlyArray<string>,
  judgments: ReadonlyArray<Pick<Judgment, 'card_id' | 'verdict'>>,
): number {
  const byCard = new Map<string, VerdictOnly[]>();
  for (const id of cardIds) byCard.set(id, []);
  for (const j of judgments) byCard.get(j.card_id)?.push({ verdict: j.verdict });

  let contested = 0;
  for (const list of byCard.values()) {
    if (summarizeCard(mode, list).contested) contested++;
  }
  return contested;
}
