/**
 * Static routes: the reviewer SPA at `/r/:token`, the owner dashboard at `/`
 * and `/q/*`, and the build assets both share at `/assets/*` (plan P2, §12).
 * Mounted last so it never shadows `/api`.
 *
 * The two HTML entries differ in who may ask for them. `/r/:token` is the
 * reviewer surface and the tunnel's whole reason to exist; the dashboard is an
 * owner surface, so over the tunnel `/` is a 404 (plan §12 "Where it lives").
 * The assets are fingerprinted bundle files with nothing owner-specific in
 * their URLs, so they stay open — the dashboard's data all comes from owner
 * routes, which need the cookie or the bearer token regardless.
 *
 * Hand-rolled rather than serve-static because the traversal guard and the
 * "no uiDir in dev" fallback are the whole job, and both are three lines.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppDeps } from '../deps.js';
import { requestIsLocal } from '../local-origin.js';

const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function contentType(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

/** Exact-size ArrayBuffer — Buffer's own is pooled and would leak neighbours. */
async function readBytes(file: string): Promise<ArrayBuffer | undefined> {
  try {
    const buf = await readFile(file);
    return new Uint8Array(buf).slice().buffer;
  } catch {
    return undefined;
  }
}

export function staticRoutes(deps: AppDeps): Hono {
  const r = new Hono();

  /** One of the two Vite HTML entries, or the same 404 a missing build gives. */
  const page = async (c: Context, file: string): Promise<Response> => {
    if (!deps.uiDir) return c.json({ error: 'ui not built' }, 404);
    const body = await readBytes(path.join(deps.uiDir, file));
    if (!body) return c.json({ error: 'ui not built' }, 404);
    return c.body(body, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  };

  r.get('/r/:token', (c) => page(c, 'index.html'));

  // The dashboard is client-routed: `/`, `/q/<slug>`, `/q/<slug>/settings` are
  // all the same document. Non-local callers get the JSON 404 they would get
  // for any unknown path, so the tunnel cannot tell the page is there at all.
  const dashboard = (c: Context): Promise<Response> =>
    requestIsLocal(c, deps) ? page(c, 'owner.html') : Promise.resolve(c.json({ error: 'not found' }, 404));

  r.get('/', dashboard);
  r.get('/q/*', dashboard);

  r.get('/assets/*', async (c) => {
    if (!deps.uiDir) return c.json({ error: 'ui not built' }, 404);
    const assetsDir = path.resolve(deps.uiDir, 'assets');
    const rel = decodeURIComponent(c.req.path.slice('/assets/'.length));
    const file = path.resolve(assetsDir, rel);
    // Traversal guard: the resolved path must stay under assets/.
    if (file !== assetsDir && !file.startsWith(assetsDir + path.sep)) {
      return c.json({ error: 'not found' }, 404);
    }
    const body = await readBytes(file);
    if (!body) return c.json({ error: 'not found' }, 404);
    return c.body(body, 200, {
      'Content-Type': contentType(file),
      // Vite fingerprints asset filenames.
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
  });

  return r;
}
