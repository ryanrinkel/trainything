/**
 * The survey card's one anonymous vote, and the totals it comes back with.
 *
 * Sent once per browser session: a visitor who takes the survey card back and
 * answers the other way keeps their first vote in the tally. If the call fails
 * or takes more than two seconds there is simply no stat.
 */
import { SURVEY_CARD } from './state.js';

export interface Totals {
  accept: number;
  reject: number;
}

const KEY = 'trainything-try-vote';
const TIMEOUT_MS = 2_000;

let inFlight: Promise<Totals | null> | null = null;

function stored(): Totals | 'sent' | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Partial<Totals> | null;
    if (parsed !== null && typeof parsed.accept === 'number' && typeof parsed.reject === 'number') {
      return { accept: parsed.accept, reject: parsed.reject };
    }
    return 'sent';
  } catch {
    return null;
  }
}

function store(value: Totals | null): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    // the module-level promise still stops a second vote on this page
  }
}

async function send(answer: 'accept' | 'reject'): Promise<Totals | null> {
  // The flag goes down before the request: a reload mid-flight must not vote twice.
  store(null);
  try {
    const response = await fetch('/api/try/vote', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ card: SURVEY_CARD, answer }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as Partial<Totals>;
    if (typeof body.accept !== 'number' || typeof body.reject !== 'number') return null;
    const totals = { accept: body.accept, reject: body.reject };
    store(totals);
    return totals;
  } catch {
    return null;
  }
}

/** Vote if this session has not, and answer with the totals (null when there are none to show). */
export function vote(answer: 'accept' | 'reject'): Promise<Totals | null> {
  if (inFlight !== null) return inFlight;
  const before = stored();
  inFlight = before === null ? send(answer) : Promise.resolve(before === 'sent' ? null : before);
  return inFlight;
}

/** "68% of 412 votes said the same." -- votes, not visitors, and it is a thank-you, not a finding. */
export function statLine(totals: Totals, answer: 'accept' | 'reject'): { figure: string; rest: string } {
  const all = totals.accept + totals.reject;
  const same = totals[answer];
  const share = all === 0 ? 0 : Math.round((same / all) * 100);
  return {
    figure: `${share}% of ${all.toLocaleString('en-US')} ${all === 1 ? 'vote' : 'votes'}`,
    rest: same * 2 >= all ? 'said the same. You’re in good company.' : 'said the same. You’re one of the few.',
  };
}
