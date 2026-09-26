/**
 * Reviewer API client (design 11.3, reviewer routes).
 *
 * Every request is same-origin and relative, with `credentials: 'same-origin'`
 * so the HttpOnly cookie the server sets at join (path-scoped to
 * `/api/r/<token>`) rides along. Errors arrive as `{ error: string }` and are
 * rethrown as `ApiError` so callers can branch on `status`.
 */
import type {
  JoinRequest,
  JoinResponse,
  JudgeRequest,
  JudgeResponse,
  NextResponse,
  ReviewerQueueMeta,
  UndoResponse,
} from '../core/model.js';

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** The share token out of `/r/<token>`. `?token=` is a dev-server fallback. */
export function tokenFromLocation(): string {
  const match = /^\/r\/([^/]+)\/?$/.exec(window.location.pathname);
  if (match?.[1]) return decodeURIComponent(match[1]);
  return new URLSearchParams(window.location.search).get('token') ?? '';
}

function base(token: string): string {
  return `/api/r/${encodeURIComponent(token)}`;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(init?.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...init?.headers,
      },
    });
  } catch {
    throw new ApiError(0, "Couldn't reach the server. Check your connection and try again.");
  }

  const text = await response.text();
  let body: unknown = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }

  if (!response.ok) {
    const message =
      typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string'
        ? (body as { error: string }).error
        : `Request failed (${response.status})`;
    throw new ApiError(response.status, message);
  }

  return body as T;
}

/** GET /api/r/:token */
export function getMeta(token: string): Promise<ReviewerQueueMeta> {
  return request<ReviewerQueueMeta>(base(token));
}

/** POST /api/r/:token/join */
export function join(token: string, body: JoinRequest): Promise<JoinResponse> {
  return request<JoinResponse>(`${base(token)}/join`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * GET /api/r/:token/next?ahead=1 -- the card, and the one after it as
 * `upcoming` so the stack can draw it before it is uncovered.
 */
export function next(token: string): Promise<NextResponse> {
  return request<NextResponse>(`${base(token)}/next?ahead=1`);
}

/**
 * POST /api/r/:token/judge?ahead=1 -- the verdict, answered with the next card
 * and its successor. `prefer` names the card the browser has already drawn, so
 * a coverage tie goes its way and the card on screen is the one served.
 */
export function judge(token: string, body: JudgeRequest, prefer: string | null): Promise<JudgeResponse> {
  const query = `ahead=1${prefer === null ? '' : `&prefer=${encodeURIComponent(prefer)}`}`;
  return request<JudgeResponse>(`${base(token)}/judge?${query}`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** POST /api/r/:token/undo -- the server owns the window; `ok: false` means too late. */
export function undo(token: string, cardId: string): Promise<UndoResponse> {
  return request<UndoResponse>(`${base(token)}/undo`, {
    method: 'POST',
    body: JSON.stringify({ card_id: cardId }),
  });
}
