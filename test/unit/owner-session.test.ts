/**
 * The owner session cookie (plan §12). The MAC is the whole credential, so
 * these tests care about exactly three things: a value we minted verifies, a
 * value we did not does not, and a reviewer cookie is not an owner cookie
 * however it is presented (design §11.4).
 */
import { describe, expect, it } from 'vitest';
import { signReviewer, verifyReviewer } from '../../src/server/cookies.js';
import {
  OWNER_COOKIE,
  OWNER_SESSION_MAX_AGE,
  newOwnerSession,
  ownerCookieHeader,
  verifyOwnerSession,
} from '../../src/server/owner-session.js';

const SECRET = 'cookie-secret-for-tests';
const NOW = new Date('2026-09-20T12:00:00.000Z');

describe('newOwnerSession', () => {
  it('mints `<exp>.<sid>.<mac>` with a 128-bit sid and a 30-day expiry', () => {
    const session = newOwnerSession(SECRET, NOW);
    const [exp, sid, mac] = session.value.split('.');

    expect(session.value.split('.')).toHaveLength(3);
    expect(sid).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(mac).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Number(exp)).toBe(Math.floor(session.expiresAt.getTime() / 1000));
    expect(session.expiresAt.getTime() - NOW.getTime()).toBe(OWNER_SESSION_MAX_AGE * 1000);
  });

  it('never mints the same session twice', () => {
    const a = newOwnerSession(SECRET, NOW);
    const b = newOwnerSession(SECRET, NOW);
    expect(a.value).not.toBe(b.value);
  });
});

describe('verifyOwnerSession', () => {
  it('returns the session id for a value we minted', () => {
    const session = newOwnerSession(SECRET, NOW);
    const sid = session.value.split('.')[1];
    expect(verifyOwnerSession(SECRET, session.value, NOW)).toBe(sid);
  });

  it('refuses a tampered MAC, sid or expiry', () => {
    const { value } = newOwnerSession(SECRET, NOW);
    const [exp, sid, mac] = value.split('.');

    // Every field is inside the MAC, so moving any one of them breaks it.
    expect(verifyOwnerSession(SECRET, `${exp}.${sid}.${mac}x`, NOW)).toBeUndefined();
    expect(verifyOwnerSession(SECRET, `${exp}.${sid}x.${mac}`, NOW)).toBeUndefined();
    expect(verifyOwnerSession(SECRET, `${Number(exp) + 86_400}.${sid}.${mac}`, NOW)).toBeUndefined();
    expect(verifyOwnerSession('another-secret', value, NOW)).toBeUndefined();
  });

  it('refuses a value that is not shaped like one of ours', () => {
    for (const value of [undefined, '', 'x', 'a.b', 'a.b.c.d', '..', 'notanumber.sid.mac']) {
      expect(verifyOwnerSession(SECRET, value, NOW), String(value)).toBeUndefined();
    }
  });

  it('refuses a passed expiry, to the second', () => {
    const session = newOwnerSession(SECRET, NOW);
    const justBefore = new Date(session.expiresAt.getTime() - 1_000);
    expect(verifyOwnerSession(SECRET, session.value, justBefore)).toBeTruthy();
    expect(verifyOwnerSession(SECRET, session.value, session.expiresAt)).toBeUndefined();
    expect(verifyOwnerSession(SECRET, session.value, new Date(session.expiresAt.getTime() + 1))).toBeUndefined();
  });
});

describe('the owner and reviewer cookies are separate domains', () => {
  it('neither value ever verifies as the other, under the same secret', () => {
    const owner = newOwnerSession(SECRET, NOW);
    const reviewer = signReviewer(SECRET, 'rv_ana', 'q_batch07');

    expect(verifyOwnerSession(SECRET, reviewer, NOW)).toBeUndefined();
    expect(verifyReviewer(SECRET, owner.value, 'q_batch07')).toBeUndefined();
  });

  it('uses a cookie name of its own', () => {
    expect(OWNER_COOKIE).toBe('tt_owner');
  });
});

describe('ownerCookieHeader', () => {
  it('is HttpOnly, SameSite=Strict, path /, 30 days, Secure only over https', () => {
    const plain = ownerCookieHeader({ value: 'v', secure: false });
    expect(plain).toBe('tt_owner=v; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000');
    expect(ownerCookieHeader({ value: 'v', secure: true })).toBe(`${plain}; Secure`);
  });
});
