/**
 * Small helpers shared by the owner and reviewer route modules: the injected
 * clock, a forgiving JSON body reader, and the one constant-time string
 * compare every credential check in `src/server` uses. Nothing route-specific
 * lives here.
 */
import { timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { ValidationError } from '../core/model.js';
import type { AppDeps } from './deps.js';

/**
 * Secret comparison whose timing does not depend on where the two values
 * first differ. `timingSafeEqual` throws on a length mismatch, so lengths are
 * compared separately and the comparison still runs, keeping the signal flat.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  const same = ab.length === bb.length;
  const left = same ? ab : bb;
  return timingSafeEqual(left, bb) && same;
}

/** The injected clock, or the real one. */
export function nowDate(deps: Pick<AppDeps, 'now'>): Date {
  return deps.now?.() ?? new Date();
}

export function nowIso(deps: Pick<AppDeps, 'now'>): string {
  return nowDate(deps).toISOString();
}

/**
 * Request body as parsed JSON. An absent or empty body is `{}` — a POST with
 * nothing to say (join on an anonymous queue) should not be a 400. Malformed
 * JSON is a ValidationError, which the app maps to 400.
 */
export async function jsonBody(c: Context): Promise<unknown> {
  const text = await c.req.text();
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ValidationError('body is not valid JSON');
  }
}
