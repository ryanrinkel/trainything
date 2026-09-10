/**
 * Small helpers shared by the owner and reviewer route modules: the injected
 * clock and a forgiving JSON body reader. Nothing route-specific lives here.
 */
import type { Context } from 'hono';
import { ValidationError } from '../core/model.js';
import type { AppDeps } from './deps.js';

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
