/**
 * The owner dashboard's one unauthenticated route (plan §12): mint the owner
 * cookie for a page the daemon itself served to a browser on this machine.
 *
 * Mounted outside the bearer-protected prefixes, because a page has no bearer
 * token — that is the entire point of it. What takes the bearer token's place
 * is `requestIsLocal && isSameOrigin`, and anything that fails either test
 * gets the same 404 an unknown path gets: over the tunnel this route must not
 * even look like it exists.
 */
import { Hono } from 'hono';
import type { OwnerSessionResponse } from '../../core/model.js';
import { requestIsHttps } from '../cookies.js';
import type { AppDeps } from '../deps.js';
import { isSameOrigin, requestIsLocal } from '../local-origin.js';
import { newOwnerSession, ownerCookieHeader } from '../owner-session.js';
import { nowDate } from '../util.js';

export function sessionRoutes(deps: AppDeps): Hono {
  const r = new Hono();

  r.post('/owner/session', (c) => {
    if (!requestIsLocal(c, deps) || !isSameOrigin(c)) return c.json({ error: 'not found' }, 404);

    const session = newOwnerSession(deps.cookieSecret, nowDate(deps));
    c.header(
      'Set-Cookie',
      ownerCookieHeader({
        value: session.value,
        secure: requestIsHttps((name) => c.req.header(name), c.req.url),
      }),
    );
    // Nothing secret in the body: the cookie is HttpOnly and the page only
    // needs to know when it will have to ask again.
    const body: OwnerSessionResponse = { ok: true, expires_at: session.expiresAt.toISOString() };
    return c.json(body);
  });

  return r;
}
