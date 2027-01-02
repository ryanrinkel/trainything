/**
 * MCP smoke: a real MCP client over stdio against the real built
 * server, which auto-starts a real daemon in a temp home.
 *
 * This is the one test that exercises what Claude Code actually runs —
 * `node dist/mcp.js` — so it runs against `dist/`, not `src/`. The build is
 * checked (and run) in `beforeAll` when `dist/mcp.js` is missing or stale.
 */
import { execSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const MCP_ENTRY = path.join(REPO, 'dist', 'mcp.js');
const SPRITES = path.join(REPO, 'test', 'fixtures', 'sprites');
const PAIRS = path.join(REPO, 'test', 'fixtures', 'from', 'pairs.json');
/** The daemon cold-starts inside these; be generous rather than flaky. */
const TIMEOUT = 60_000;

/** Newest mtime under a directory, so a stale `dist/` triggers a rebuild. */
async function newestMtime(dir: string): Promise<number> {
  let newest = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, await newestMtime(full));
    else newest = Math.max(newest, (await stat(full)).mtimeMs);
  }
  return newest;
}

async function ensureBuild(): Promise<void> {
  const fresh =
    existsSync(MCP_ENTRY) && statSync(MCP_ENTRY).mtimeMs >= (await newestMtime(path.join(REPO, 'src')));
  if (fresh) return;
  execSync('pnpm build', { cwd: REPO, stdio: 'inherit' });
}

/** A port nothing is listening on, so the temp home gets its own daemon. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

/** Tool results are `{content: [{type, text}]}`; this is the text of the first block. */
function textOf(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return content
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('\n');
}

function jsonOf(result: unknown): Record<string, unknown> {
  return JSON.parse(textOf(result)) as Record<string, unknown>;
}

describe('mcp server over stdio', () => {
  let home: string;
  let client: Client;

  beforeAll(async () => {
    await ensureBuild();
    home = await mkdtemp(path.join(tmpdir(), 'tt-mcp-'));
    const port = await freePort();

    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value === 'string') env[key] = value;
    }
    env['TRAINYTHING_HOME'] = home;
    env['TRAINYTHING_URL'] = `http://127.0.0.1:${port}`;

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [MCP_ENTRY],
      env,
      cwd: REPO,
      stderr: 'pipe',
    });
    client = new Client({ name: 'mcp-smoke', version: '0.0.0' });
    await client.connect(transport);
  }, TIMEOUT);

  afterAll(async () => {
    await client?.close().catch(() => undefined);
    // The MCP process spawned a detached daemon; it outlives the transport.
    const pidFile = path.join(home, 'server.pid');
    if (existsSync(pidFile)) {
      const pid = Number.parseInt((await readFile(pidFile, 'utf8')).trim(), 10);
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          /* already gone */
        }
      }
    }
    // Windows cannot delete the database while the dying daemon still holds it.
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }, TIMEOUT);

  it('advertises the seven tools, each with a description', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      ['add_cards', 'close_queue', 'create_queue', 'get_results', 'get_status', 'list_queues', 'share_queue'].sort(),
    );
    for (const tool of tools) {
      expect(tool.description, `${tool.name} has no description`).toBeTruthy();
      expect((tool.description ?? '').length).toBeGreaterThan(80);
    }

    // The record path has to be discoverable from the tool list alone.
    const add = tools.find((t) => t.name === 'add_cards');
    expect(add?.description).toContain('`from`');
    expect(add?.description).toContain('sort');
    expect(Object.keys((add?.inputSchema.properties ?? {}) as Record<string, unknown>)).toEqual(
      expect.arrayContaining(['from', 'select', 'map', 'sort', 'limit', 'sample']),
    );
    const create = tools.find((t) => t.name === 'create_queue');
    expect(create?.description).toContain('`prompt`');
    expect(Object.keys((create?.inputSchema.properties ?? {}) as Record<string, unknown>)).toEqual(
      expect.arrayContaining(['prompt', 'target']),
    );
  });

  it('serves the guide resource as markdown', async () => {
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toContain('trainything://guide');

    const read = await client.readResource({ uri: 'trainything://guide' });
    const first = read.contents[0];
    expect(first?.mimeType).toBe('text/markdown');
    expect(first !== undefined && 'text' in first ? first.text : '').toContain('create_queue');
  });

  it('runs a queue end to end', async () => {
    const created = jsonOf(
      await client.callTool({ name: 'create_queue', arguments: { title: 'MCP smoke' } }),
    );
    const queueId = String(created['queue_id']);
    expect(queueId.startsWith('q_')).toBe(true);
    expect(created['local_url']).toBeTruthy();

    const added = jsonOf(
      await client.callTool({ name: 'add_cards', arguments: { queue_id: queueId, paths: [SPRITES] } }),
    );
    expect(added['added']).toBe(12);
    expect(added['total']).toBe(12);

    const status = jsonOf(await client.callTool({ name: 'get_status', arguments: { queue_id: queueId } }));
    expect(status['cards']).toBe(12);
    expect(status['judged']).toBe(0);

    const summary = textOf(
      await client.callTool({ name: 'get_results', arguments: { queue_id: queueId, format: 'summary' } }),
    );
    expect(summary).toContain('12 cards');

    const outPath = path.join(home, 'results.json');
    const written = jsonOf(
      await client.callTool({
        name: 'get_results',
        arguments: { queue_id: queueId, format: 'json', out: outPath },
      }),
    );
    expect(written['path']).toBe(outPath);
    expect(existsSync(outPath)).toBe(true);
    expect(Number(written['bytes'])).toBeGreaterThan(0);

    const closed = jsonOf(await client.callTool({ name: 'close_queue', arguments: { queue_id: queueId } }));
    expect(typeof closed['closed_at']).toBe('string');

    const listed = JSON.parse(
      textOf(await client.callTool({ name: 'list_queues', arguments: { all: true } })),
    ) as Array<Record<string, unknown>>;
    expect(listed.map((q) => q['queue_id'])).toContain(queueId);
    expect(listed.find((q) => q['queue_id'] === queueId)?.['title']).toBe('MCP smoke');
  }, TIMEOUT);

  it('maps a records file into a queue that asks a question', async () => {
    const created = jsonOf(
      await client.callTool({
        name: 'create_queue',
        arguments: {
          title: 'MCP smoke — dialogue',
          prompt: 'Is this really Ellis speaking?',
          target: 2,
        },
      }),
    );
    const queueId = String(created['queue_id']);
    const queue = created['queue'] as Record<string, unknown>;
    expect(queue['prompt']).toBe('Is this really Ellis speaking?');
    expect(queue['target']).toBe(2);

    // Six records in the fixture; three least-confident ones are worth a human.
    const added = jsonOf(
      await client.callTool({
        name: 'add_cards',
        arguments: {
          queue_id: queueId,
          from: PAIRS,
          map: { ref: '.id', text: '.line', meta: ['.confidence'] },
          sort: [{ by: 'meta.confidence' }],
          limit: 3,
        },
      }),
    );
    expect(added['added']).toBe(3);
    expect(added['total']).toBe(3);

    const results = JSON.parse(
      textOf(await client.callTool({ name: 'get_results', arguments: { queue_id: queueId, format: 'json' } })),
    ) as {
      queue: { prompt: string; target: number };
      cards: Array<{ ref: string; items: Array<{ text: string }>; meta: Record<string, unknown> }>;
    };
    expect(results.queue.prompt).toBe('Is this really Ellis speaking?');
    expect(results.queue.target).toBe(2);
    expect(results.cards.map((c) => c.ref)).toEqual(['p3', 'p6', 'p1']);
    expect(results.cards[0]?.items[0]?.text).toBe('"Nobody\'s coming for us."');
    expect(results.cards[0]?.meta).toEqual({ confidence: 0.15 });
  }, TIMEOUT);

  it('creates a choose queue with its options, and a match queue from inline cards', async () => {
    const options = [
      { id: 'happy', label: 'Happy', hint: 'playful, teasing' },
      { id: 'smug', label: 'Smug' },
      { id: 'angry', label: 'Angry' },
    ];
    const created = jsonOf(
      await client.callTool({
        name: 'create_queue',
        arguments: {
          title: 'MCP smoke — emotions',
          prompt: 'What is Peter feeling here?',
          mode: 'choose',
          options,
        },
      }),
    );
    const queue = created['queue'] as Record<string, unknown>;
    expect(queue['mode']).toBe('choose');
    expect(queue['options']).toEqual(options);

    // A card may bring its own list; `label` is how a proposed answer is shown.
    const added = jsonOf(
      await client.callTool({
        name: 'add_cards',
        arguments: {
          queue_id: String(created['queue_id']),
          cards: [
            { ref: 'l01', text: '"Second to the right…"', label: 'happy' },
            { ref: 'l02', text: '"I forget them after I kill them."', options: [...options, { id: 'cold', label: 'Cold' }] },
          ],
        },
      }),
    );
    expect(added['added']).toBe(2);

    const doc = JSON.parse(
      textOf(
        await client.callTool({
          name: 'get_results',
          arguments: { queue_id: String(created['queue_id']), format: 'json' },
        }),
      ),
    ) as { queue: { options: unknown }; cards: Array<{ ref: string; label: string | null; options: unknown }> };
    expect(doc.queue.options).toEqual(options);
    expect(doc.cards[0]).toMatchObject({ ref: 'l01', label: 'happy', options: null });
    expect((doc.cards[1]?.options as Array<{ id: string }>).map((o) => o.id)).toEqual(['happy', 'smug', 'angry', 'cold']);

    const match = jsonOf(
      await client.callTool({ name: 'create_queue', arguments: { title: 'MCP smoke — who said it', mode: 'match' } }),
    );
    const matched = jsonOf(
      await client.callTool({
        name: 'add_cards',
        arguments: {
          queue_id: String(match['queue_id']),
          cards: [
            {
              ref: 'm01',
              items: [
                { text: '"Second to the right…"', side: 'left' },
                { text: 'Peter', side: 'right' },
                { text: 'Wendy', side: 'right' },
              ],
            },
          ],
        },
      }),
    );
    expect(matched['added']).toBe(1);
  }, TIMEOUT);

  it('refuses options in a mode that has none, with a message an agent can act on', async () => {
    const result = await client.callTool({
      name: 'create_queue',
      arguments: { title: 'MCP smoke — bad options', mode: 'single', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('options apply to choose and select mode only');
  }, TIMEOUT);

  it('refuses add_cards with no source', async () => {
    const created = jsonOf(
      await client.callTool({ name: 'create_queue', arguments: { title: 'MCP smoke — no source' } }),
    );
    const result = await client.callTool({
      name: 'add_cards',
      arguments: { queue_id: String(created['queue_id']) },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('exactly one');
  }, TIMEOUT);
});
