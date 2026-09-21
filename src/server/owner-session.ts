/**
 * The owner cookie (plan §12 "Auth — the part with weight").
 *
 * Owner routes want the bearer token, and a page cannot read one off disk.
 * `POST /api/owner/session` mints this cookie instead, but only for a request
 * that provably came from a browser on this machine (./local-origin.ts); the
 * bearer middleware then accepts it in place of the header.
 *
 * The value is `<exp>.<sid>.<mac>`:
 *   sid — 128 random bits, base64url. Identifies the session and nothing else;
 *         there is no row behind it, so nothing has to be cleaned up.
 *   exp — unix seconds, 30 days out. Inside the MAC, so it cannot be extended.
 *   mac — HMAC-SHA256 over a domain-separated payload with the cookie secret.
 *
 * The domain prefix is the whole reason a reviewer cookie can never verify
 * here and vice versa: same secret, different MAC input, different cookie name
 * (design §11.4 — "neither is accepted for the other's routes").
 */
import { createHmac } from 'node:crypto';
import { base64url, newShareToken } from '../core/ids.js';
import { constantTimeEqual } from './util.js';

export const OWNER_COOKIE = 'tt_owner';

/** 30 days, in seconds. */
export const OWNER_SESSION_MAX_AGE = 2_592_000;

/**
 * Domain separation. The NUL byte cannot occur in a base64url sid or in a
 * decimal expiry, so no reviewer payload can ever collide with an owner one.
 */
const MAC_DOMAIN = 'trainything-owner-session\0';

function mac(secret: string, exp: string, sid: string): string {
  const payload = `${MAC_DOMAIN}${exp}.${sid}`;
  return base64url(new Uint8Array(createHmac('sha256', secret).update(payload, 'utf8').digest()));
}

export interface OwnerSession {
  /** Cookie value: `<exp>.<sid>.<mac>` */
  value: string;
  expiresAt: Date;
}

/** A fresh session, valid for 30 days from `now`. */
export function newOwnerSession(secret: string, now: Date): OwnerSession {
  const expiresAt = new Date(now.getTime() + OWNER_SESSION_MAX_AGE * 1000);
  const exp = String(Math.floor(expiresAt.getTime() / 1000));
  const sid = newShareToken();
  return { value: `${exp}.${sid}.${mac(secret, exp, sid)}`, expiresAt };
}

/** The session id when the value is ours and still valid, else undefined. */
export function verifyOwnerSession(secret: string, value: string | undefined, now: Date): string | undefined {
  if (value === undefined || value === '') return undefined;
  // Both the sid and the MAC are base64url, which never contains a dot, so a
  // well-formed value has exactly three parts.
  const parts = value.split('.');
  if (parts.length !== 3) return undefined;
  const [exp, sid, presented] = parts;
  if (exp === undefined || sid === undefined || presented === undefined) return undefined;
  if (!/^\d{1,15}$/.test(exp) || sid === '') return undefined;
  if (!constantTimeEqual(presented, mac(secret, exp, sid))) return undefined;
  // Checked after the MAC: an attacker learns nothing from the answer except
  // that their forgery failed.
  if (Number(exp) * 1000 <= now.getTime()) return undefined;
  return sid;
}

/**
 * `SameSite=Strict` because no other site has any business causing a request
 * to the dashboard, and `Path=/` because the dashboard's own HTML lives at the
 * root while its API lives under `/api` (the reviewer cookie, by contrast, is
 * scoped to one queue's path and must never reach the owner surface).
 */
export function ownerCookieHeader(args: { value: string; secure: boolean }): string {
  const parts = [
    `${OWNER_COOKIE}=${args.value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${OWNER_SESSION_MAX_AGE}`,
  ];
  if (args.secure) parts.push('Secure');
  return parts.join('; ');
}
