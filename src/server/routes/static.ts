/**
 * Static routes: the reviewer SPA at `/r/:token` and its build assets at
 * `/assets/*` (plan P2). Mounted last so it never shadows `/api`.
 *
 * Hand-rolled rather than serve-static because the traversal guard and the
 * "no uiDir in dev" fallback are the whole job, and both are three lines.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Hono } from 'hono';
import type { AppDeps } from '../deps.js';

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

  r.get('/r/:token', async (c) => {
    if (!deps.uiDir) return c.json({ error: 'ui not built' }, 404);
    const body = await readBytes(path.join(deps.uiDir, 'index.html'));
    if (!body) return c.json({ error: 'ui not built' }, 404);
    return c.body(body, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  });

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
