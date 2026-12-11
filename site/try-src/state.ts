/**
 * The demo's whole backend: a deck, and this visitor's verdicts in
 * `sessionStorage`. Nothing here talks to a server.
 *
 * The lines shown as "what your agent reads" come from the real `labelsJsonl`
 * fed a results document assembled here, so the format on screen is the
 * product's by construction.
 */
import { summarizeCard } from '../../src/core/consensus.js';
import type { ResultsDocument, ReviewerCard, Verdict } from '../../src/core/model.js';
import { labelsJsonl } from '../../src/core/results/labels.js';
import deck from './deck.json' with { type: 'json' };

interface DeckCard {
  id: string;
  ref: string;
  prompt?: string;
  image?: string;
  text?: string;
}

export interface DemoJudgment {
  card_id: string;
  verdict: Verdict;
  note: string | null;
  ms: number | null;
  at: string;
}

interface DemoState {
  joined: boolean;
  /** oldest first: the last one is the only one undo will take back */
  judgments: DemoJudgment[];
}

export const TITLE: string = deck.title;
export const INTRO: string = deck.intro;
export const PROMPT: string = deck.prompt;
export const SURVEY_CARD = 'survey-1';

/** Framed by the landing page: verdicts are also posted to the parent. */
export const EMBED: boolean =
  new URLSearchParams(window.location.search).get('embed') === '1' && window.parent !== window;

const SPRITES = import.meta.glob<string>('./sprites/*.png', { eager: true, query: '?url', import: 'default' });
const SPRITE_SIZE = 256;

function toCard(card: DeckCard): ReviewerCard {
  const image = card.image === undefined ? null : (SPRITES[`./sprites/${card.image}`] ?? null);
  return {
    id: card.id,
    ref: card.ref,
    prompt: card.prompt ?? null,
    label: null,
    options: null,
    meta: {},
    items: [
      {
        id: `${card.id}-item`,
        kind: card.image === undefined ? 'text' : 'image',
        ref: card.ref,
        side: null,
        text: card.text ?? null,
        mime: card.image === undefined ? 'text/plain' : 'image/png',
        width: card.image === undefined ? null : SPRITE_SIZE,
        height: card.image === undefined ? null : SPRITE_SIZE,
        duration_ms: null,
        bytes: null,
        meta: {},
        media_url: image,
      },
    ],
  };
}

export const CARDS: ReviewerCard[] = (deck.cards as DeckCard[]).map(toCard);

const KEY = 'trainything-try';

// sessionStorage can be denied (a private window, a sandboxed frame): the demo
// then keeps its state in memory and still runs to the end.
let memory: DemoState | null = null;

export function load(): DemoState {
  if (memory !== null) return memory;
  let state: DemoState = { joined: false, judgments: [] };
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (raw !== null) {
      const parsed = JSON.parse(raw) as Partial<DemoState>;
      if (typeof parsed.joined === 'boolean' && Array.isArray(parsed.judgments)) {
        state = { joined: parsed.joined, judgments: parsed.judgments };
      }
    }
  } catch {
    // start fresh
  }
  memory = state;
  return state;
}

export function save(state: DemoState): void {
  memory = state;
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // memory only
  }
}

/** Forget the verdicts and start the deck again. The vote flag is kept. */
export function reset(): void {
  save({ joined: false, judgments: [] });
}

function resultsDocument(judgments: readonly DemoJudgment[]): ResultsDocument {
  const at = judgments[0]?.at ?? null;
  const cards = CARDS.map((card) => {
    const mine = judgments
      .filter((j) => j.card_id === card.id)
      .map((j) => ({ reviewer: 'you', verdict: j.verdict, note: j.note, ms: j.ms, at: j.at }));
    return {
      id: card.id,
      ref: card.ref,
      prompt: card.prompt,
      label: card.label,
      options: null,
      meta: {},
      items: [],
      judgments: mine,
      summary: summarizeCard('single', mine),
    };
  });
  const count = (verdict: string): number => judgments.filter((j) => j.verdict === verdict).length;
  return {
    trainything: '1',
    queue: {
      id: 'try',
      slug: 'try',
      title: TITLE,
      mode: 'single',
      intro: INTRO,
      feedback: 'optional',
      identity: 'anonymous',
      order: 'fixed',
      completion: {},
      options: null,
      prompt: PROMPT,
      target: null,
      status: 'open',
      created_at: at ?? '',
      closed_at: null,
      project: 'try',
    },
    reviewers: [
      { id: 'you', name: null, email: null, judged: judgments.length, first_at: at, last_at: judgments.at(-1)?.at ?? null },
    ],
    cards,
    summary: {
      cards: cards.length,
      judged: cards.filter((c) => c.judgments.length > 0).length,
      reviewers: 1,
      accept: count('accept'),
      reject: count('reject'),
      skip: count('skip'),
      a: 0,
      b: 0,
      counts: {},
      contested: 0,
      notes: judgments.filter((j) => j.note !== null).length,
    },
  };
}

/** One `labels.jsonl` line per card this visitor has judged, in deck order. */
export function judgedLines(judgments: readonly DemoJudgment[] = load().judgments): { ref: string; line: string }[] {
  const lines = labelsJsonl(resultsDocument(judgments)).trimEnd().split('\n');
  const judged = new Set(judgments.map((j) => j.card_id));
  return CARDS.flatMap((card, i) => (judged.has(card.id) ? [{ ref: card.ref, line: lines[i] ?? '' }] : []));
}

/** This visitor's answer to the survey card, if it was a yes or a no. */
export function surveyAnswer(): 'accept' | 'reject' | null {
  const verdict = load().judgments.find((j) => j.card_id === SURVEY_CARD)?.verdict;
  return verdict === 'accept' || verdict === 'reject' ? verdict : null;
}

export type EmbedEvent = 'ready' | 'verdict' | 'undo';

/**
 * Tell the framing page what the agent would read now. `line` is the card the
 * event is about (null for `ready` and for an undo, which removes a line);
 * `lines` is the whole readback, so the parent never has to keep state.
 */
export function announce(type: EmbedEvent, cardId: string | null): void {
  if (!EMBED) return;
  const all = judgedLines();
  const ref = cardId === null ? null : (CARDS.find((c) => c.id === cardId)?.ref ?? null);
  window.parent.postMessage(
    {
      source: 'trainything-try',
      type,
      ref,
      line: type === 'verdict' ? (all.find((l) => l.ref === ref)?.line ?? null) : null,
      lines: all.map((l) => l.line),
      done: all.length === CARDS.length,
    },
    // The landing page is on this origin; nobody else gets the message.
    window.location.origin,
  );
}
