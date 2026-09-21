/**
 * The owner API client (design §8.1, §8.2; plan P1 `client.ts`).
 *
 * The CLI and the MCP server are both thin clients over HTTP — this file is
 * the "thin". It also carries auto-start: check `/health`, and if the base URL
 * is local and nothing answers, spawn a detached daemon and wait for it.
 *
 * `connect()` never blocks longer than `timeoutMs` (default 15 s), because the
 * MCP server calls it and an agent must not hang on a dead socket.
 */
import path from 'node:path';
import { isRunning, readPid, spawnDaemon } from './infra/daemon.js';
import { ensureHome, readConfig, resolveHome } from './infra/home.js';
import type {
  AddCardsRequest,
  AddCardsResponse,
  CreateQueueResponse,
  PatchQueueResponse,
  Queue,
  QueueConfigInput,
  QueueListEntry,
  QueuePatch,
  QueueStatusResponse,
  ReopenResponse,
  ResultFormat,
  ShareResponse,
} from './core/model.js';

export const DEFAULT_PORT = 4747;
/** How long a single `/health` probe may take before we call the server down. */
const HEALTH_TIMEOUT_MS = 1_500;
/** Gap between `/health` probes while a freshly spawned daemon boots. */
const POLL_INTERVAL_MS = 250;
const DEFAULT_START_TIMEOUT_MS = 15_000;

export interface ClientOptions {
  baseUrl?: string;
  token?: string;
  /** Overrides `TRAINYTHING_HOME` for this call. */
  home?: string;
  /** false: never spawn a daemon, fail instead. */
  autoStart?: boolean;
  /** Budget for auto-start, in ms. Default 15 000. */
  timeoutMs?: number;
}

export class ClientError extends Error {
  constructor(message: string, readonly status: number, readonly body: unknown) {
    super(message);
    this.name = 'ClientError';
  }
}

export interface HealthResponse {
  ok: boolean;
  version: string;
  tunnel: string | null;
}

export type ResultsResponse =
  | { body: string; contentType: string }
  | { path: string; bytes: number; format: ResultFormat };

export interface ResultsOptions {
  format?: ResultFormat;
  out?: string;
  includeContested?: boolean;
}

function homeDir(opts?: ClientOptions): string {
  return opts?.home !== undefined && opts.home !== '' ? path.resolve(opts.home) : resolveHome();
}

/**
 * Precedence: explicit option, then the environment, then `config.json`, then
 * the default port. One value decides local versus hosted (design §11.2).
 */
export function resolveBaseUrl(opts?: ClientOptions): string {
  if (opts?.baseUrl !== undefined && opts.baseUrl !== '') return stripSlash(opts.baseUrl);
  const env = process.env['TRAINYTHING_URL'];
  if (env !== undefined && env !== '') return stripSlash(env);
  const config = readConfig(homeDir(opts));
  if (config?.base_url !== undefined && config.base_url !== '') return stripSlash(config.base_url);
  return `http://127.0.0.1:${config?.port ?? DEFAULT_PORT}`;
}

function stripSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/** Auto-start only makes sense for a server we could actually spawn. */
export function isLocalUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

function portOf(url: string): number {
  const parsed = new URL(url);
  if (parsed.port !== '') return Number.parseInt(parsed.port, 10);
  return parsed.protocol === 'https:' ? 443 : 80;
}

function bindOf(url: string): string {
  const host = new URL(url).hostname.toLowerCase();
  if (host === 'localhost' || host === '::1' || host === '[::1]') return '127.0.0.1';
  return host;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The server's `{error}` body is the message an owner should read. */
function messageFor(status: number, body: unknown, fallback: string): string {
  if (typeof body === 'object' && body !== null) {
    const err = (body as Record<string, unknown>)['error'];
    if (typeof err === 'string' && err !== '') return err;
  }
  if (typeof body === 'string' && body.trim() !== '') return body.trim();
  return `${fallback} (HTTP ${status})`;
}

export class OwnerClient {
  constructor(readonly baseUrl: string, private token: string) {}

  private url(pathname: string, query?: Record<string, string | undefined>): string {
    const url = new URL(`${this.baseUrl}${pathname}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, value);
    }
    return url.toString();
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return { Authorization: `Bearer ${this.token}`, ...extra };
  }

  private async send(
    method: string,
    pathname: string,
    opts?: {
      query?: Record<string, string | undefined>;
      json?: unknown;
      body?: BodyInit;
      contentType?: string;
      signal?: AbortSignal;
    },
  ): Promise<Response> {
    const headers = this.headers();
    let body: BodyInit | undefined;
    if (opts?.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.json);
    } else if (opts?.body !== undefined) {
      if (opts.contentType !== undefined) headers['content-type'] = opts.contentType;
      body = opts.body;
    }

    const init: RequestInit = { method, headers };
    if (body !== undefined) init.body = body;
    if (opts?.signal !== undefined) init.signal = opts.signal;

    let res: Response;
    try {
      res = await fetch(this.url(pathname, opts?.query), init);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new ClientError(`cannot reach ${this.baseUrl}: ${reason}`, 0, null);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* not JSON; the text is the body */
      }
      throw new ClientError(messageFor(res.status, parsed, `${method} ${pathname} failed`), res.status, parsed);
    }
    return res;
  }

  private async json<T>(method: string, pathname: string, opts?: Parameters<OwnerClient['send']>[2]): Promise<T> {
    const res = await this.send(method, pathname, opts);
    return (await res.json()) as T;
  }

  async health(signal?: AbortSignal): Promise<HealthResponse> {
    const init: RequestInit = {};
    if (signal !== undefined) init.signal = signal;
    const res = await fetch(`${this.baseUrl}/health`, init);
    if (!res.ok) throw new ClientError(`health check failed`, res.status, null);
    return (await res.json()) as HealthResponse;
  }

  createQueue(input: QueueConfigInput): Promise<CreateQueueResponse> {
    return this.json('POST', '/api/queues', { json: input });
  }

  listQueues(project?: string): Promise<QueueListEntry[]> {
    return this.json('GET', '/api/queues', { query: { project } });
  }

  getQueue(id: string): Promise<{ queue: Queue; local_url: string; share_url: string | null }> {
    return this.json('GET', `/api/queues/${encodeURIComponent(id)}`);
  }

  status(id: string): Promise<QueueStatusResponse> {
    return this.json('GET', `/api/queues/${encodeURIComponent(id)}/status`);
  }

  addCards(id: string, req: AddCardsRequest): Promise<AddCardsResponse> {
    return this.json('POST', `/api/queues/${encodeURIComponent(id)}/cards`, { json: req });
  }

  share(id: string, slug?: string): Promise<ShareResponse> {
    return this.json('POST', `/api/queues/${encodeURIComponent(id)}/share`, {
      json: slug === undefined ? {} : { slug },
    });
  }

  close(id: string): Promise<{ closed_at: string }> {
    return this.json('POST', `/api/queues/${encodeURIComponent(id)}/close`, { json: {} });
  }

  reopen(id: string): Promise<ReopenResponse> {
    return this.json('POST', `/api/queues/${encodeURIComponent(id)}/reopen`, { json: {} });
  }

  /**
   * Settings only. `mode` and `order` are refused once the queue has cards,
   * and `slug` renames the link (plan §12 D2); `status` never travels here.
   */
  patchQueue(id: string, patch: QueuePatch): Promise<PatchQueueResponse> {
    return this.json('PATCH', `/api/queues/${encodeURIComponent(id)}`, { json: patch });
  }

  /**
   * With `out` the server writes the file and answers `{path, bytes, format}`;
   * without it the rendered document comes back inline (design §10.1).
   */
  async results(id: string, opts?: ResultsOptions): Promise<ResultsResponse> {
    const query: Record<string, string | undefined> = {
      format: opts?.format,
      out: opts?.out,
      include_contested: opts?.includeContested === true ? '1' : undefined,
    };
    // The server resolves a relative `out` against this, not against its own cwd.
    if (opts?.out !== undefined) query['cwd'] = process.cwd();

    const res = await this.send('GET', `/api/queues/${encodeURIComponent(id)}/results`, { query });
    if (opts?.out !== undefined) {
      return (await res.json()) as { path: string; bytes: number; format: ResultFormat };
    }
    return {
      body: await res.text(),
      contentType: res.headers.get('content-type') ?? 'text/plain',
    };
  }

  uploadBlob(bytes: Uint8Array, mime: string): Promise<{ sha256: string; bytes: number; mime: string }> {
    // A raw body is enough and avoids a multipart encoder; the server accepts
    // both (design §11.3).
    return this.json('POST', '/api/blobs', {
      body: bytes as unknown as BodyInit,
      contentType: mime === '' ? 'application/octet-stream' : mime,
    });
  }
}

async function probeHealth(client: OwnerClient, timeoutMs: number): Promise<boolean> {
  try {
    const res = await client.health(AbortSignal.timeout(timeoutMs));
    return res.ok === true;
  } catch {
    return false;
  }
}

/**
 * A ready client. Spawns the daemon when the configured base URL is local and
 * nothing answers `/health` (design §8.2).
 */
export async function connect(opts?: ClientOptions): Promise<OwnerClient> {
  const dir = homeDir(opts);
  const home = ensureHome(dir);
  const baseUrl = resolveBaseUrl(opts);
  const envToken = process.env['TRAINYTHING_TOKEN'];
  const token =
    opts?.token !== undefined && opts.token !== ''
      ? opts.token
      : envToken !== undefined && envToken !== ''
        ? envToken
        : home.config.owner_token;

  const client = new OwnerClient(baseUrl, token);
  if (await probeHealth(client, HEALTH_TIMEOUT_MS)) return client;

  if (opts?.autoStart === false) {
    throw new Error(`no TrainyThing server at ${baseUrl} (auto-start disabled)`);
  }
  if (!isLocalUrl(baseUrl)) {
    throw new Error(`no TrainyThing server at ${baseUrl} (not a local URL, so it will not be started here)`);
  }

  // Two clients (say the CLI and the MCP server) can race here; if a daemon
  // is already booting under the pidfile, wait for it instead of spawning a
  // second one that would only fail to bind the port.
  const existing = readPid(home.pidFile);
  if (existing === undefined || !isRunning(existing)) {
    await spawnDaemon({ port: portOf(baseUrl), bind: bindOf(baseUrl), home: home.dir });
  }

  const budget = opts?.timeoutMs ?? DEFAULT_START_TIMEOUT_MS;
  const deadline = Date.now() + budget;
  for (;;) {
    if (await probeHealth(client, Math.min(HEALTH_TIMEOUT_MS, Math.max(250, deadline - Date.now())))) {
      return client;
    }
    if (Date.now() >= deadline) break;
    await sleep(POLL_INTERVAL_MS);
  }

  throw new Error(
    `started a server for ${baseUrl} but it did not become healthy within ${budget} ms; see ${home.logFile}`,
  );
}
