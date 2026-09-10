/**
 * Owner routes (design §11.3). Mounted at `/api`; bearer auth is applied in
 * app.ts so this file never re-checks it.
 *
 * P0 implements `GET /queues`. The rest are registered as 501 so later phases
 * fill in a handler body without touching app.ts.
 */
import { Hono } from 'hono';
import type { QueueListEntry } from '../../core/model.js';
import type { AppDeps } from '../deps.js';

const NOT_IMPLEMENTED = { error: 'not implemented' } as const;

export function ownerRoutes(deps: AppDeps): Hono {
  const r = new Hono();

  r.get('/queues', async (c) => {
    const project = c.req.query('project');
    const queues = await deps.store.listQueues(project === undefined ? undefined : { project });
    const entries: QueueListEntry[] = [];
    for (const q of queues) {
      const counts = await deps.store.countsForQueue(q.id);
      entries.push({
        queue_id: q.id,
        title: q.title,
        project: q.project,
        status: q.status,
        progress: {
          cards: counts.cards,
          judged: counts.judged,
          reviewers: counts.reviewers,
          // P1 replaces this with core/completion.ts.
          done: q.status === 'closed',
        },
        created_at: q.created_at,
      });
    }
    return c.json(entries);
  });

  // --- P1 --------------------------------------------------------------
  r.post('/queues', (c) => c.json(NOT_IMPLEMENTED, 501));
  r.get('/queues/:id/status', (c) => c.json(NOT_IMPLEMENTED, 501));
  r.get('/queues/:id/results', (c) => c.json(NOT_IMPLEMENTED, 501));
  r.post('/queues/:id/cards', (c) => c.json(NOT_IMPLEMENTED, 501));
  r.post('/queues/:id/close', (c) => c.json(NOT_IMPLEMENTED, 501));
  r.post('/blobs', (c) => c.json(NOT_IMPLEMENTED, 501));
  // --- P4 --------------------------------------------------------------
  r.post('/queues/:id/share', (c) => c.json(NOT_IMPLEMENTED, 501));
  // Registered after the more specific `/queues/:id/*` routes.
  r.get('/queues/:id', (c) => c.json(NOT_IMPLEMENTED, 501));

  return r;
}
