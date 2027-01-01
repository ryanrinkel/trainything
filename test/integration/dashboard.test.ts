/**
 * The owner dashboard's auth and its two static entries, in process.
 *
 * Every test here is about who is allowed to ask, not what comes back: the
 * owner routes' own behaviour lives in owner.test.ts. The remote address is a
 * `let` the tests flip, which is the whole reason `AppDeps.remoteAddress` is
 * injected rather than read from the socket inside `createApp`.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CreateQueueResponse, OwnerSessionResponse } from '../../src/core/model.js';
import { DiskBlobStore } from '../../src/infra/disk-blobs.js';
import { SqliteStore } from '../../src/infra/sqlite-store.js';
import { createApp } from '../../src/server/app.js';
import { signReviewer } from '../../src/server/cookies.js';
import type { AppDeps } from '../../src/server/deps.js';
import { OWNER_COOKIE } from '../../src/server/owner-session.js';

const TOKEN = 'owner-token-for-tests';
const SECRET = 'cookie-secret-for-tests';
const ORIGIN = 'http://127.0.0.1:4747';

/** What a request through the quick tunnel looks like when it reaches us. */
const TUNNEL_HEADERS = {
  'X-Forwarded-For': '203.0.113.7',
  'X-Forwarded-Proto': 'https',
  'CF-Connecting-IP': '203.0.113.7',
  'CF-Ray': '7f1a2b3c4d5e-LHR',
};

describe('owner dashboard', () => {
  let dir: string;
  let uiDir: string;
  let store: SqliteStore;
  let app: Hono;
  let remote: string | undefined;
  let clock: Date;

  const deps = (overrides: Partial<AppDeps> = {}): AppDeps => ({
    store,
    blobs: new DiskBlobStore(path.join(dir, 'blobs')),
    tunnel: null,
    ownerToken: TOKEN,
    cookieSecret: SECRET,
    uiDir,
    version: '0.0.1-test',
    localUrl: ORIGIN,
    now: () => clock,
    remoteAddress: () => remote,
    ...overrides,
  });

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'tt-dash-'));
    uiDir = path.join(dir, 'ui');
    await mkdir(path.join(uiDir, 'assets'), { recursive: true });
    await writeFile(path.join(uiDir, 'index.html'), '<!doctype html><title>review</title>');
    await writeFile(path.join(uiDir, 'owner.html'), '<!doctype html><title>dashboard</title>');
    await writeFile(path.join(uiDir, 'assets', 'owner-abc123.js'), 'console.log(1)');

    store = new SqliteStore(':memory:');
    remote = '127.0.0.1';
    clock = new Date('2026-09-20T12:00:00.000Z');
    app = createApp(deps());
  });

  afterEach(async () => {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });

  // --- helpers -------------------------------------------------------------

  const request = async (pathname: string, init: RequestInit = {}, origin = ORIGIN): Promise<Response> =>
    await app.request(`${origin}${pathname}`, init);

  const openSession = async (): Promise<string> => {
    const res = await request('/api/owner/session', { method: 'POST', headers: { Origin: ORIGIN } });
    expect(res.status).toBe(200);
    const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie.startsWith(`${OWNER_COOKIE}=`)).toBe(true);
    return cookie;
  };

  /** GET /api/queues, the cheapest owner route, with whatever headers are given. */
  const queues = (headers: Record<string, string>): Promise<Response> => request('/api/queues', { headers });

  const seedQueue = async (): Promise<CreateQueueResponse> => {
    const res = await request('/api/queues', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Batch 07 sprites' }),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as CreateQueueResponse;
  };

  // --- POST /api/owner/session --------------------------------------------

  it('mints the cookie for a same-origin request from a local browser', async () => {
    const res = await request('/api/owner/session', { method: 'POST', headers: { Origin: ORIGIN } });
    expect(res.status).toBe(200);

    const body = (await res.json()) as OwnerSessionResponse;
    expect(body.ok).toBe(true);
    expect(Date.parse(body.expires_at) - clock.getTime()).toBe(2_592_000 * 1000);

    const header = res.headers.get('set-cookie') ?? '';
    expect(header).toContain('tt_owner=');
    expect(header).toContain('Path=/');
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Strict');
    expect(header).toContain('Max-Age=2592000');
    // Plain http locally, so no Secure; the tunnel never reaches this route.
    expect(header).not.toContain('Secure');
  });

  it('accepts Sec-Fetch-Site: same-origin when there is no Origin', async () => {
    const res = await request('/api/owner/session', {
      method: 'POST',
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('tt_owner=');
  });

  it('404s — never 401 — for anything that is not a local same-origin request', async () => {
    const cases: [string, () => Promise<Response>][] = [
      ['X-Forwarded-For', () =>
        request('/api/owner/session', {
          method: 'POST',
          headers: { Origin: ORIGIN, 'X-Forwarded-For': '203.0.113.7' },
        })],
      ['CF-Connecting-IP', () =>
        request('/api/owner/session', {
          method: 'POST',
          headers: { Origin: ORIGIN, 'CF-Connecting-IP': '203.0.113.7' },
        })],
      ['the whole tunnel shape', () =>
        request('/api/owner/session', { method: 'POST', headers: { ...TUNNEL_HEADERS } })],
      ['a foreign Origin', () =>
        request('/api/owner/session', { method: 'POST', headers: { Origin: 'http://evil.example' } })],
      ['Sec-Fetch-Site: cross-site', () =>
        request('/api/owner/session', { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' } })],
      ['no Origin and no Sec-Fetch-Site', () => request('/api/owner/session', { method: 'POST' })],
      ['a rebound foreign Host', () =>
        request(
          '/api/owner/session',
          { method: 'POST', headers: { Origin: 'http://evil.example:4747' } },
          'http://evil.example:4747',
        )],
      ['a rebound Host header', () =>
        request('/api/owner/session', {
          method: 'POST',
          headers: { Origin: ORIGIN, Host: 'evil.example:4747' },
        })],
    ];

    for (const [name, run] of cases) {
      const res = await run();
      expect(res.status, name).toBe(404);
      expect(await res.json(), name).toEqual({ error: 'not found' });
      expect(res.headers.get('set-cookie'), name).toBeNull();
    }
  });

  it('404s for a peer that is not on this machine', async () => {
    remote = '203.0.113.7';
    const res = await request('/api/owner/session', { method: 'POST', headers: { Origin: ORIGIN } });
    expect(res.status).toBe(404);
  });

  it('fails closed when no remoteAddress is wired at all', async () => {
    const unwired = createApp({ ...deps(), remoteAddress: undefined });
    const res = await unwired.request(`${ORIGIN}/api/owner/session`, {
      method: 'POST',
      headers: { Origin: ORIGIN },
    });
    expect(res.status).toBe(404);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  // --- the cookie on owner routes -----------------------------------------

  it('accepts the cookie on an owner route, same-origin', async () => {
    const cookie = await openSession();
    const res = await queues({ Cookie: cookie, Origin: ORIGIN });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it('accepts the cookie with Sec-Fetch-Site: same-origin and no Origin — a download link', async () => {
    const cookie = await openSession();
    const res = await queues({ Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' });
    expect(res.status).toBe(200);
  });

  it('401s the cookie whenever the request is not local and same-origin', async () => {
    const cookie = await openSession();
    const cases: [string, Record<string, string>][] = [
      ['a foreign Origin', { Cookie: cookie, Origin: 'http://evil.example' }],
      ['Sec-Fetch-Site: none', { Cookie: cookie, 'Sec-Fetch-Site': 'none' }],
      ['Sec-Fetch-Site: cross-site', { Cookie: cookie, 'Sec-Fetch-Site': 'cross-site' }],
      ['no Origin at all', { Cookie: cookie }],
      ['a forwarded header', { Cookie: cookie, Origin: ORIGIN, 'X-Forwarded-For': '203.0.113.7' }],
      ['a rebound Host', { Cookie: cookie, Origin: ORIGIN, Host: 'evil.example:4747' }],
    ];
    for (const [name, headers] of cases) {
      const res = await queues(headers);
      expect(res.status, name).toBe(401);
      expect(await res.json(), name).toEqual({ error: 'unauthorized' });
    }
  });

  it('401s a tampered, expired, or borrowed cookie value', async () => {
    const cookie = await openSession();
    const value = cookie.slice(`${OWNER_COOKIE}=`.length);
    const [exp, sid, mac] = value.split('.');

    // The first character, not the last: the last one of a base64url MAC
    // carries two unused bits, so changing it can decode to the same bytes.
    const m = mac ?? '';
    const tampered = `${OWNER_COOKIE}=${exp}.${sid}.${m.startsWith('A') ? 'B' : 'A'}${m.slice(1)}`;
    expect((await queues({ Cookie: tampered, Origin: ORIGIN })).status).toBe(401);

    const extended = `${OWNER_COOKIE}=${Number(exp) + 86_400}.${sid}.${mac}`;
    expect((await queues({ Cookie: extended, Origin: ORIGIN })).status).toBe(401);

    // A reviewer cookie is a different MAC domain, so it is not an owner one
    // even presented under the owner's name.
    const reviewer = `${OWNER_COOKIE}=${signReviewer(SECRET, 'rv_ana', 'q_batch07')}`;
    expect((await queues({ Cookie: reviewer, Origin: ORIGIN })).status).toBe(401);

    // Still good today…
    expect((await queues({ Cookie: cookie, Origin: ORIGIN })).status).toBe(200);
    // …and gone 31 days from now.
    clock = new Date('2026-10-21T12:00:00.000Z');
    expect((await queues({ Cookie: cookie, Origin: ORIGIN })).status).toBe(401);
  });

  it('leaves the bearer token alone: no Origin, a foreign Origin, both fine', async () => {
    const cases: Record<string, string>[] = [
      { Authorization: `Bearer ${TOKEN}` },
      { Authorization: `Bearer ${TOKEN}`, Origin: 'http://evil.example' },
      { Authorization: `Bearer ${TOKEN}`, ...TUNNEL_HEADERS },
    ];
    for (const headers of cases) {
      expect((await queues(headers)).status).toBe(200);
    }
  });

  it('401s every owner route for a tunnel-shaped request, and 404s the session route', async () => {
    const created = await seedQueue();
    const id = created.queue_id;
    const cookie = await openSession();
    // The worst case: a tunnelled caller who somehow has the cookie.
    const headers = { ...TUNNEL_HEADERS, Cookie: cookie };

    const routes: [string, RequestInit][] = [
      ['/api/queues', {}],
      [`/api/queues/${id}`, {}],
      [`/api/queues/${id}/status`, {}],
      [`/api/queues/${id}/results`, {}],
      [`/api/queues/${id}/results/bundle.zip`, {}],
      [`/api/queues/${id}/cards`, { method: 'POST', body: '{}' }],
      [`/api/queues/${id}/share`, { method: 'POST', body: '{}' }],
      [`/api/queues/${id}/close`, { method: 'POST', body: '{}' }],
      [`/api/queues/${id}/reopen`, { method: 'POST', body: '{}' }],
      [`/api/queues/${id}`, { method: 'PATCH', body: JSON.stringify({ title: 'Hijacked' }) }],
      ['/api/blobs', { method: 'POST', body: 'x' }],
    ];
    for (const [pathname, init] of routes) {
      const res = await request(pathname, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
      expect(res.status, `${init.method ?? 'GET'} ${pathname}`).toBe(401);
    }

    const session = await request('/api/owner/session', { method: 'POST', headers });
    expect(session.status).toBe(404);

    // Nothing changed behind the 401s.
    const still = await request(`/api/queues/${id}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(((await still.json()) as CreateQueueResponse).queue.title).toBe('Batch 07 sprites');
  });

  it('does nothing for a reviewer: the owner cookie is not a reviewer cookie', async () => {
    const created = await seedQueue();
    const cookie = await openSession();
    const res = await request(`/api/r/${created.queue.share_token}/next`, {
      headers: { Cookie: cookie, Origin: ORIGIN },
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'join first' });
  });

  // --- static -------------------------------------------------------------

  it('serves the dashboard at / and at any client-routed path below /q', async () => {
    for (const pathname of ['/', '/q/jarvis-visualizer', '/q/jarvis-visualizer/settings']) {
      const res = await request(pathname);
      expect(res.status, pathname).toBe(200);
      expect(res.headers.get('content-type'), pathname).toContain('text/html');
      expect(res.headers.get('cache-control'), pathname).toBe('no-cache');
      expect(await res.text(), pathname).toContain('dashboard');
    }
  });

  it('404s the dashboard over the tunnel, so `/` is not even a page there', async () => {
    for (const [name, run] of [
      ['forwarded headers', () => request('/', { headers: TUNNEL_HEADERS })],
      ['a non-loopback peer', async () => {
        remote = '203.0.113.7';
        return request('/');
      }],
      ['a rebound Host', () => request('/', { headers: { Host: 'evil.example:4747' } })],
      ['a rebound URL', () => request('/q/x', {}, 'http://evil.example:4747')],
    ] as [string, () => Promise<Response>][]) {
      const res = await run();
      expect(res.status, name).toBe(404);
      expect(res.headers.get('content-type'), name).toContain('application/json');
      expect(await res.json(), name).toEqual({ error: 'not found' });
    }
  });

  it('says "ui not built" when the dashboard entry is missing', async () => {
    await rm(path.join(uiDir, 'owner.html'));
    const res = await request('/');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'ui not built' });
  });

  it('still serves the reviewer SPA and the assets over the tunnel', async () => {
    const spa = await request('/r/jarvis-visualizer', { headers: TUNNEL_HEADERS });
    expect(spa.status).toBe(200);
    expect(await spa.text()).toContain('review');

    const asset = await request('/assets/owner-abc123.js', { headers: TUNNEL_HEADERS });
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toContain('text/javascript');
  });
});
