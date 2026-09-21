/**
 * The Hono app factory (plan §4, design §11.3).
 *
 * Route mounting and cross-cutting concerns (auth, error shape) live here;
 * handlers live in ./routes/*. Later phases fill in handlers without touching
 * this file.
 */
import { Hono } from 'hono';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { ZodError } from 'zod';
import { ConflictError, DuplicateJudgmentError, NotFoundError, ValidationError } from '../core/model.js';
import type { AppDeps } from './deps.js';
import { isSameOrigin, requestIsLocal } from './local-origin.js';
import { OWNER_COOKIE, verifyOwnerSession } from './owner-session.js';
import { ownerRoutes } from './routes/owner.js';
import { reviewerRoutes } from './routes/reviewer.js';
import { sessionRoutes } from './routes/session.js';
import { staticRoutes } from './routes/static.js';
import { constantTimeEqual, nowDate } from './util.js';

/**
 * The owner cookie stands in for the bearer token only for a request a local
 * browser made to this daemon's own page (plan §12). Both halves matter: the
 * loopback checks keep the tunnel out, the same-origin check keeps another
 * site from driving the daemon with a cookie the browser would attach for it.
 */
function ownerSessionAuth(deps: AppDeps, c: Context): boolean {
  if (!requestIsLocal(c, deps) || !isSameOrigin(c)) return false;
  return verifyOwnerSession(deps.cookieSecret, getCookie(c, OWNER_COOKIE), nowDate(deps)) !== undefined;
}

/**
 * Auth for owner routes — required even on localhost so a tunnel can never
 * reach them (design §11.4). The bearer token passes on its own, whatever the
 * Origin: the CLI, the MCP server and curl send no Origin at all.
 */
function ownerAuth(deps: AppDeps): MiddlewareHandler {
  return async (c, next) => {
    const header = c.req.header('Authorization') ?? '';
    const prefix = 'Bearer ';
    const presented = header.startsWith(prefix) ? header.slice(prefix.length) : '';
    const bearerOk = presented.length > 0 && constantTimeEqual(presented, deps.ownerToken);
    if (!bearerOk && !ownerSessionAuth(deps, c)) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    await next();
  };
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();

  app.get('/health', (c) =>
    c.json({
      ok: true,
      version: deps.version,
      tunnel: deps.tunnel?.current()?.public_url ?? null,
    }),
  );

  // Owner surface only. `/api/r/*` is the reviewer surface and must stay open
  // to anyone holding a share token.
  const auth = ownerAuth(deps);
  app.use('/api/queues', auth);
  app.use('/api/queues/*', auth);
  app.use('/api/blobs', auth);
  app.use('/api/blobs/*', auth);

  // Outside the prefixes above on purpose: minting the cookie is what a page
  // does *before* it has any credential (plan §12).
  app.route('/api', sessionRoutes(deps));
  app.route('/api', ownerRoutes(deps));
  app.route('/api/r', reviewerRoutes(deps));
  app.route('/', staticRoutes(deps));

  app.notFound((c) => c.json({ error: 'not found' }, 404));

  app.onError((err, c) => {
    if (err instanceof ValidationError || err instanceof ZodError) {
      return c.json({ error: err.message }, 400);
    }
    if (err instanceof NotFoundError) return c.json({ error: err.message }, 404);
    if (err instanceof DuplicateJudgmentError || err instanceof ConflictError) {
      return c.json({ error: err.message }, 409);
    }
    process.stderr.write(`${err.stack ?? String(err)}\n`);
    return c.json({ error: 'internal error' }, 500);
  });

  return app;
}
