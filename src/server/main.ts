// Must come first: Node emits the node:sqlite ExperimentalWarning when the
// module loads, so the filter has to be installed before anything imports it.
import '../infra/quiet-warnings.js';

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { CloudflaredTunnel } from '../infra/cloudflared.js';
import { DiskBlobStore } from '../infra/disk-blobs.js';
import { ensureHome } from '../infra/home.js';
import { SqliteStore } from '../infra/sqlite-store.js';
import { packageRoot, version } from '../infra/version.js';
import { createApp } from './app.js';
import type { AppDeps } from './deps.js';

export interface RunningServer {
  close(): Promise<void>;
  url: string;
}

/**
 * Locates the built SPA. `dist/ui` sits next to `dist/main.js` in a published
 * package; running from source there is no sibling, so fall back to the
 * repository's `dist/ui` and finally to null (the API still works, `/r/:token`
 * 404s until `pnpm build:ui` has run).
 */
export function resolveUiDir(): string | null {
  const candidates = [
    fileURLToPath(new URL('./ui', import.meta.url)),
    path.join(packageRoot, 'dist', 'ui'),
  ];
  for (const dir of candidates) {
    if (existsSync(path.join(dir, 'index.html'))) return dir;
  }
  return null;
}

export async function startServer(opts: {
  port: number;
  bind: string;
  home?: string;
}): Promise<RunningServer> {
  const home = ensureHome(opts.home);
  const store = new SqliteStore(home.dbPath);
  const blobs = new DiskBlobStore(home.blobsDir);
  // Lazy: nothing is downloaded or spawned until the first `share` calls
  // start(). Tunnel lifetime = daemon lifetime (design §14 q5).
  const tunnel = new CloudflaredTunnel({ binDir: home.binDir });
  const localUrl = `http://${opts.bind}:${opts.port}`;

  const deps: AppDeps = {
    store,
    blobs,
    tunnel,
    ownerToken: home.config.owner_token,
    cookieSecret: home.config.cookie_secret,
    uiDir: resolveUiDir(),
    version,
    localUrl,
    // The peer address of the socket. The dashboard's cookie auth refuses
    // anything that is not loopback (plan §12), and there is no way to get
    // this from the Request alone — it comes from the node adapter.
    remoteAddress: (c) => getConnInfo(c).remote.address,
  };

  const app = createApp(deps);
  const server = serve({ fetch: app.fetch, port: opts.port, hostname: opts.bind });

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    await tunnel.stop();
    await store.close();
  };

  const shutdown = (): void => {
    void close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  process.stdout.write(`trainything serving on ${localUrl} (home: ${home.dir})\n`);
  return { close, url: localUrl };
}
