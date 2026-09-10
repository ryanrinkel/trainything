/**
 * Reviewer cookies (design §11.4, plan P4).
 *
 * The cookie is `<reviewer_id>.<base64url(HMAC-SHA256(secret, reviewer_id + "." + queue_id))>`.
 * Binding the queue id into the MAC means a cookie minted for one queue can
 * never authenticate on another, even if both live in the same browser.
 *
 * It is path-scoped to `/api/r/<share_token>`, so one browser holds one cookie
 * per queue under the same name without collisions, and the cookie is never
 * sent to the owner surface.
 *
 * The MAC is the whole check: the value carries no expiry of its own, and the
 * server always re-loads the reviewer row and confirms it belongs to the queue
 * before trusting the id.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { base64url } from '../core/ids.js';

export const REVIEWER_COOKIE = 'tt_rv';

/** One year, in seconds. */
export const REVIEWER_COOKIE_MAX_AGE = 31_536_000;

function mac(secret: string, payload: string): string {
  return base64url(new Uint8Array(createHmac('sha256', secret).update(payload, 'utf8').digest()));
}

function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  // timingSafeEqual throws on a length mismatch; compare lengths separately
  // and still run the comparison so the timing signal stays flat.
  const same = ab.length === bb.length;
  const left = same ? ab : bb;
  return timingSafeEqual(left, bb) && same;
}

export function signReviewer(secret: string, reviewerId: string, queueId: string): string {
  return `${reviewerId}.${mac(secret, `${reviewerId}.${queueId}`)}`;
}

/** The reviewer id when the value is a valid MAC for this queue, else undefined. */
export function verifyReviewer(
  secret: string,
  value: string | undefined,
  queueId: string,
): string | undefined {
  if (value === undefined || value === '') return undefined;
  // The MAC is base64url and never contains a dot, so the last dot splits it
  // off even if a reviewer id ever grew one.
  const dot = value.lastIndexOf('.');
  if (dot <= 0 || dot === value.length - 1) return undefined;
  const reviewerId = value.slice(0, dot);
  const presented = value.slice(dot + 1);
  return constantTimeEqual(presented, mac(secret, `${reviewerId}.${queueId}`)) ? reviewerId : undefined;
}

export function reviewerCookieHeader(args: { value: string; token: string; secure: boolean }): string {
  const parts = [
    `${REVIEWER_COOKIE}=${args.value}`,
    // Share tokens are base64url, so encodeURIComponent is a no-op on a real
    // token and a guard against header injection on anything else.
    `Path=/api/r/${encodeURIComponent(args.token)}`,
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${REVIEWER_COOKIE_MAX_AGE}`,
  ];
  if (args.secure) parts.push('Secure');
  return parts.join('; ');
}

/** Either a `Headers`-like object or a lookup function (e.g. `c.req.header`). */
export type HeaderSource =
  | { get(name: string): string | null | undefined }
  | ((name: string) => string | undefined);

function headerValue(source: HeaderSource, name: string): string | undefined {
  const value = typeof source === 'function' ? source(name) : source.get(name);
  return value === null || value === undefined ? undefined : value;
}

/**
 * Was this request served over HTTPS? The tunnel terminates TLS and forwards
 * over plain HTTP, so `X-Forwarded-Proto` is the signal that matters; the
 * optional `url` covers a server that terminates TLS itself.
 */
export function requestIsHttps(headers: HeaderSource, url?: string): boolean {
  const forwarded = headerValue(headers, 'X-Forwarded-Proto');
  if (forwarded !== undefined) {
    const first = forwarded.split(',')[0]?.trim().toLowerCase();
    if (first === 'https') return true;
  }
  if (url !== undefined) {
    try {
      return new URL(url).protocol === 'https:';
    } catch {
      return false;
    }
  }
  return false;
}
