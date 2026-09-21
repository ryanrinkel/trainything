/**
 * The Hono app factory (plan §4, design §11.3).
 *
 * Route mounting and cross-cutting concerns (auth, error shape) live here;
 * handlers live in ./routes/*. Later phases fill in handlers without touching
 * this file.
 */
import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import type { MiddlewareHandler } from 'hono';
import { ZodError } from 'zod';
import { ConflictError, DuplicateJudgmentError, NotFoundError, ValidationError } from '../core/model.js';
import type { AppDeps } from './deps.js';
import { ownerRoutes } from './routes/owner.js';
import { reviewerRoutes } from './routes/reviewer.js';
import { staticRoutes } from './routes/static.js';

function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  // timingSafeEqual throws on length mismatch; compare lengths separately and
  // still run the comparison so the timing signal stays flat.
  const same = ab.length === bb.length;
  const left = same ? ab : bb;
  return timingSafeEqual(left, bb) && same;
}

/**
 * Bearer auth for owner routes — required even on localhost so a tunnel can
 * never reach them (design §11.4).
 */
function bearerAuth(token: string): MiddlewareHandler {
  return async (c, next) => {
    const header = c.req.header('Authorization') ?? '';
    const prefix = 'Bearer ';
    const presented = header.startsWith(prefix) ? header.slice(prefix.length) : '';
    if (presented.length === 0 || !constantTimeEqual(presented, token)) {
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
  const auth = bearerAuth(deps.ownerToken);
  app.use('/api/queues', auth);
  app.use('/api/queues/*', auth);
  app.use('/api/blobs', auth);
  app.use('/api/blobs/*', auth);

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
