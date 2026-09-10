/**
 * Reviewer routes (design §11.3). Mounted at `/api/r`; scoped by share token,
 * never by the owner bearer token — the tunnel exposes exactly these.
 *
 * P2 implements the loop; P4 adds join with name + email and the signed
 * cookie. Every route is registered now so the shape is fixed.
 */
import { Hono } from 'hono';
import type { AppDeps } from '../deps.js';

const NOT_IMPLEMENTED = { error: 'not implemented' } as const;

export function reviewerRoutes(_deps: AppDeps): Hono {
  const r = new Hono();

  r.get('/:token', (c) => c.json(NOT_IMPLEMENTED, 501));
  r.post('/:token/join', (c) => c.json(NOT_IMPLEMENTED, 501));
  r.get('/:token/next', (c) => c.json(NOT_IMPLEMENTED, 501));
  r.post('/:token/judge', (c) => c.json(NOT_IMPLEMENTED, 501));
  r.post('/:token/undo', (c) => c.json(NOT_IMPLEMENTED, 501));
  r.get('/:token/media/:item_id', (c) => c.json(NOT_IMPLEMENTED, 501));

  return r;
}
