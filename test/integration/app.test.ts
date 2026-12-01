import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { DiskBlobStore } from '../../src/infra/disk-blobs.js';
import { SqliteStore } from '../../src/infra/sqlite-store.js';
import { createApp } from '../../src/server/app.js';

const TOKEN = 'owner-token-for-tests';

describe('createApp', () => {
  let dir: string;
  let store: SqliteStore;
  let app: Hono;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'tt-app-'));
    store = new SqliteStore(':memory:');
    app = createApp({
      store,
      blobs: new DiskBlobStore(path.join(dir, 'blobs')),
      tunnel: null,
      ownerToken: TOKEN,
      cookieSecret: 'cookie-secret-for-tests',
      uiDir: null,
      version: '0.0.1-test',
      localUrl: 'http://127.0.0.1:4747',
    });
  });

  afterEach(async () => {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('serves /health without auth', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: '0.0.1-test', tunnel: null });
  });

  it('rejects owner routes without a bearer token', async () => {
    const res = await app.request('/api/queues');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  });

  it('rejects owner routes with the wrong token', async () => {
    for (const header of ['Bearer nope', `Bearer ${TOKEN}x`, TOKEN, 'Basic ' + TOKEN]) {
      const res = await app.request('/api/queues', { headers: { Authorization: header } });
      expect(res.status).toBe(401);
    }
  });

  it('lists queues with the right token', async () => {
    const empty = await app.request('/api/queues', { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual([]);

    await store.createQueue({
      id: 'q_test1',
      owner_id: 'local',
      project: 'sprites',
      title: 'Batch 07',
      intro: null,
      outro: null,
      mode: 'single',
      feedback: 'optional',
      identity: 'name_email',
      order: 'coverage',
      options: null,
      completion: {},
      prompt: null,
      target: null,
      share_token: null,
      created_at: '2026-09-09T12:00:00.000Z',
    });

    const listed = await app.request('/api/queues', { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(await listed.json()).toEqual([
      {
        queue_id: 'q_test1',
        slug: null,
        title: 'Batch 07',
        project: 'sprites',
        status: 'open',
        progress: { cards: 0, judged: 0, reviewers: 0, contested: 0, done: false },
        created_at: '2026-09-09T12:00:00.000Z',
        last_activity_at: null,
      },
    ]);
  });

  it('leaves reviewer routes open to the tunnel (404 on a bad token, never 401)', async () => {
    const res = await app.request('/api/r/nope');
    expect(res.status).toBe(404);
    expect((await res.json()) as { error: string }).toHaveProperty('error');
  });

  it('404s unknown paths as JSON', async () => {
    const res = await app.request('/nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ error: 'not found' });
  });

  it('404s the SPA when the UI is not built', async () => {
    const res = await app.request('/r/sometoken');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'ui not built' });
  });
});
