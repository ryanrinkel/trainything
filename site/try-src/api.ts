/**
 * The demo's stand-in for `src/ui/api.ts`: the five reviewer calls, answered
 * in the page from the deck. Same names, same shapes, same errors, so the
 * reviewer UI runs on it unchanged.
 */
import type {
  JoinRequest,
  JoinResponse,
  JudgeRequest,
  JudgeResponse,
  NextResponse,
  ReviewerProgress,
  ReviewerQueueMeta,
  UndoResponse,
} from '../../src/core/model.js';
import { announce, CARDS, INTRO, load, PROMPT, save, TITLE } from './state.js';

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** The demo is one queue whatever the path, which lets it live at /try. */
export function tokenFromLocation(): string {
  return 'demo';
}

/** A short wait on a verdict, so the card moves as it does against a real server. */
const JUDGE_MS = 120;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function progress(): ReviewerProgress {
  return { judged: load().judgments.length, total: CARDS.length, target: null };
}

function nextResponse(): NextResponse {
  const judged = new Set(load().judgments.map((j) => j.card_id));
  const left = CARDS.filter((card) => !judged.has(card.id));
  const card = left[0];
  if (card === undefined) return { done: true, reason: 'seen_all', progress: progress() };
  return { done: false, card, progress: progress(), upcoming: left[1] ?? null };
}

function reviewer(): { id: string; name: null; judged: number } {
  return { id: 'you', name: null, judged: load().judgments.length };
}

let announced = false;

export async function getMeta(_token: string): Promise<ReviewerQueueMeta> {
  const state = load();
  if (!announced) {
    announced = true;
    announce('ready', null);
  }
  return {
    queue_id: 'try',
    title: TITLE,
    intro: INTRO,
    outro: null,
    mode: 'single',
    feedback: 'optional',
    identity: 'anonymous',
    status: 'open',
    total: CARDS.length,
    prompt: PROMPT,
    target: null,
    options: null,
    reviewer: state.joined ? reviewer() : null,
  };
}

export async function join(_token: string, _body: JoinRequest): Promise<JoinResponse> {
  save({ ...load(), joined: true });
  return { reviewer: reviewer() };
}

export async function next(_token: string): Promise<NextResponse> {
  return nextResponse();
}

export async function judge(_token: string, body: JudgeRequest, _prefer: string | null): Promise<JudgeResponse> {
  await wait(JUDGE_MS);
  const state = load();
  if (!CARDS.some((card) => card.id === body.card_id)) throw new ApiError(404, 'No such card.');
  if (state.judgments.some((j) => j.card_id === body.card_id)) throw new ApiError(409, 'Already judged.');
  save({
    ...state,
    judgments: [
      ...state.judgments,
      {
        card_id: body.card_id,
        verdict: body.verdict,
        note: body.note ?? null,
        ms: body.ms ?? null,
        at: new Date().toISOString(),
      },
    ],
  });
  announce('verdict', body.card_id);
  return { judgment_id: `j-${body.card_id}`, progress: progress(), next: nextResponse() };
}

export async function undo(_token: string, cardId: string): Promise<UndoResponse> {
  const state = load();
  // As the server does: only this reviewer's newest judgment comes back.
  if (state.judgments.at(-1)?.card_id !== cardId) return { ok: false, progress: progress() };
  save({ ...state, judgments: state.judgments.slice(0, -1) });
  announce('undo', cardId);
  return { ok: true, progress: progress() };
}
