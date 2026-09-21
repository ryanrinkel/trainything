/**
 * Owner API client (design §11.3 owner routes, plan §12).
 *
 * Owner routes want the bearer token, which a page cannot read off disk, so
 * the dashboard trades a loopback-only `POST /api/owner/session` for an
 * HttpOnly cookie and rides that instead. Two consequences shape this file:
 *
 *   - the session is established once at startup, and re-established once on
 *     the first 401 (the cookie expired while the tab sat open) before the
 *     request is retried;
 *   - when the session itself is refused the page is not on the machine
 *     running TrainyThing, and nothing else here can work: that surfaces as a
 *     `SessionError` the app turns into a full-page explanation.
 *
 * Every request is same-origin and relative with `credentials: 'same-origin'`,
 * which also makes the browser send `Origin` — the header the server checks
 * before it accepts the cookie in place of the token.
 */
import type {
  AddCardsResponse,
  CardInput,
  OwnerSessionResponse,
  PatchQueueResponse,
  Queue,
  QueueListEntry,
  QueuePatch,
  QueueStatusResponse,
  ResultsDocument,
  ShareResponse,
} from '../../core/model.js';

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** The owner session could not be established: this page is not on the host. */
export class SessionError extends ApiError {
  constructor(message: string) {
    super(401, message);
    this.name = 'SessionError';
  }
}

export interface QueueDetail {
  queue: Queue;
  local_url: string;
  share_url: string | null;
}

export interface CloseResponse {
  closed_at: string;
  queue: Queue;
}

export interface BlobResponse {
  sha256: string;
  bytes: number;
  mime: string;
}

async function parse(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function errorMessage(body: unknown, status: number): string {
  if (typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string') {
    return (body as { error: string }).error;
  }
  return `Request failed (${status})`;
}

async function send(url: string, init?: RequestInit): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  // FormData carries its own multipart boundary; anything else we send is JSON.
  if (init?.body !== undefined && !(init.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  try {
    return await fetch(url, {
      ...init,
      credentials: 'same-origin',
      headers: { ...headers, ...init?.headers },
    });
  } catch {
    throw new ApiError(0, "Couldn't reach the server. Is TrainyThing still running?");
  }
}

/**
 * A refused session is a property of where the page is open, not of one
 * request, so it is announced once and the app swaps in a full-page
 * explanation instead of letting every panel show its own error.
 */
const sessionListeners = new Set<() => void>();
let lost = false;

export function isSessionLost(): boolean {
  return lost;
}

export function onSessionLost(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}

/**
 * Ask for the owner cookie. Answers only on loopback with no forwarded
 * headers, so a failure here is the diagnosis, not a retryable error.
 */
export async function startSession(): Promise<OwnerSessionResponse> {
  const response = await send('/api/owner/session', { method: 'POST', body: '{}' });
  const body = await parse(response);
  if (!response.ok) {
    lost = true;
    for (const listener of sessionListeners) listener();
    throw new SessionError(errorMessage(body, response.status));
  }
  lost = false;
  return body as OwnerSessionResponse;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response = await send(url, init);

  if (response.status === 401) {
    // The cookie expired under an open tab. One new session, one retry; a
    // second 401 means the cookie is not the problem.
    await startSession();
    response = await send(url, init);
  }

  const body = await parse(response);
  if (!response.ok) throw new ApiError(response.status, errorMessage(body, response.status));
  return body as T;
}

function handlePath(handle: string): string {
  return `/api/queues/${encodeURIComponent(handle)}`;
}

/** GET /api/queues */
export function listQueues(project?: string): Promise<QueueListEntry[]> {
  const query = project !== undefined && project !== '' ? `?project=${encodeURIComponent(project)}` : '';
  return request<QueueListEntry[]>(`/api/queues${query}`);
}

/** GET /api/queues/:handle */
export function getQueue(handle: string): Promise<QueueDetail> {
  return request<QueueDetail>(handlePath(handle));
}

/** GET /api/queues/:handle/status */
export function getStatus(handle: string): Promise<QueueStatusResponse> {
  return request<QueueStatusResponse>(`${handlePath(handle)}/status`);
}

/** GET /api/queues/:handle/results?format=json */
export function getResults(handle: string): Promise<ResultsDocument> {
  return request<ResultsDocument>(`${handlePath(handle)}/results?format=json`);
}

/** PATCH /api/queues/:handle — only the fields the owner changed. */
export function patchQueue(handle: string, patch: QueuePatch): Promise<PatchQueueResponse> {
  return request<PatchQueueResponse>(handlePath(handle), {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

/** POST /api/queues/:handle/share — starts the tunnel when there is none. */
export function startShare(handle: string): Promise<ShareResponse> {
  return request<ShareResponse>(`${handlePath(handle)}/share`, { method: 'POST', body: '{}' });
}

/** POST /api/queues/:handle/close */
export function closeQueue(handle: string): Promise<CloseResponse> {
  return request<CloseResponse>(`${handlePath(handle)}/close`, { method: 'POST', body: '{}' });
}

/** POST /api/queues/:handle/reopen */
export function reopenQueue(handle: string): Promise<{ queue: Queue }> {
  return request<{ queue: Queue }>(`${handlePath(handle)}/reopen`, { method: 'POST', body: '{}' });
}

/** POST /api/blobs — one file, multipart, field `file`. */
export function uploadBlob(file: File): Promise<BlobResponse> {
  const form = new FormData();
  form.append('file', file);
  return request<BlobResponse>('/api/blobs', { method: 'POST', body: form });
}

/** POST /api/queues/:handle/cards with inline cards. */
export function addCards(handle: string, cards: CardInput[]): Promise<AddCardsResponse> {
  return request<AddCardsResponse>(`${handlePath(handle)}/cards`, {
    method: 'POST',
    body: JSON.stringify({ cards }),
  });
}

/**
 * Download links are plain `<a href download>`: the server checks
 * `Sec-Fetch-Site: same-origin` on them, and a navigation carries the cookie
 * without any of this file's help.
 */
export function downloadUrl(handle: string, format: 'labels' | 'preferences' | 'summary'): string {
  return `${handlePath(handle)}/results?format=${format}&download=1`;
}

export function bundleUrl(handle: string): string {
  return `${handlePath(handle)}/results/bundle.zip`;
}

/** The reviewer media route: no cookie needed, and it knows every item. */
export function mediaUrl(slug: string, itemId: string): string {
  return `/api/r/${encodeURIComponent(slug)}/media/${encodeURIComponent(itemId)}`;
}

/** One sentence out of whatever was thrown, for an error line in the page. */
export function describeError(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong.';
}
