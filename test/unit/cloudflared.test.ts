import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CloudflaredTunnel,
  MANUAL_INSTALL_URL,
  parseTunnelUrl,
  releaseAssetName,
} from '../../src/infra/cloudflared.js';

/** How current cloudflared prints the quick-tunnel URL: a box on stderr. */
const BANNER = [
  '2026-09-09T12:00:00Z INF +--------------------------------------------------------------------------------------------+',
  '2026-09-09T12:00:00Z INF |  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |',
  '2026-09-09T12:00:00Z INF |  https://abc-def-ghi.trycloudflare.com                                                     |',
  '2026-09-09T12:00:00Z INF +--------------------------------------------------------------------------------------------+',
];

describe('parseTunnelUrl', () => {
  it('finds the URL in the banner line cloudflared prints', () => {
    expect(parseTunnelUrl(BANNER[2] as string)).toBe('https://abc-def-ghi.trycloudflare.com');
    expect(parseTunnelUrl(BANNER.join('\n'))).toBe('https://abc-def-ghi.trycloudflare.com');
  });

  it('handles real-looking hostnames with digits and many words', () => {
    expect(
      parseTunnelUrl(
        '2026-09-09T12:00:01Z INF |  https://sound-frost-42-marine.trycloudflare.com  |',
      ),
    ).toBe('https://sound-frost-42-marine.trycloudflare.com');
  });

  it('returns undefined for noise', () => {
    expect(parseTunnelUrl('')).toBeUndefined();
    expect(parseTunnelUrl('INF Requesting new quick Tunnel on trycloudflare.com...')).toBeUndefined();
    expect(parseTunnelUrl('INF Connection registered connIndex=0 location=lhr01')).toBeUndefined();
    expect(parseTunnelUrl('https://example.com/not-a-tunnel')).toBeUndefined();
    expect(parseTunnelUrl('http://insecure.trycloudflare.com')).toBeUndefined();
  });

  it('takes the first URL when a chunk has two', () => {
    const chunk = 'see https://one-two-three.trycloudflare.com and https://four-five.trycloudflare.com';
    expect(parseTunnelUrl(chunk)).toBe('https://one-two-three.trycloudflare.com');
  });
});

describe('releaseAssetName', () => {
  it('maps the supported platform/arch pairs', () => {
    const table: [string, string, string][] = [
      ['linux', 'x64', 'cloudflared-linux-amd64'],
      ['linux', 'arm64', 'cloudflared-linux-arm64'],
      ['darwin', 'x64', 'cloudflared-darwin-amd64.tgz'],
      ['darwin', 'arm64', 'cloudflared-darwin-arm64.tgz'],
      ['win32', 'x64', 'cloudflared-windows-amd64.exe'],
    ];
    for (const [platform, arch, expected] of table) {
      expect(releaseAssetName(platform, arch)).toBe(expected);
    }
  });

  it('throws for unsupported combinations, naming the manual install URL', () => {
    for (const [platform, arch] of [
      ['win32', 'arm64'],
      ['linux', 'ia32'],
      ['freebsd', 'x64'],
      ['aix', 'ppc64'],
    ]) {
      expect(() => releaseAssetName(platform, arch)).toThrow(MANUAL_INSTALL_URL);
    }
    expect(() => releaseAssetName('win32', 'arm64')).toThrow(/win32\/arm64/);
  });
});

/** An EventEmitter that looks enough like a ChildProcess for the provider. */
class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  pid = 4242;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  signals: (string | undefined)[] = [];

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killed = true;
    const name = typeof signal === 'number' ? String(signal) : signal;
    this.signals.push(name);
    // A real child goes away shortly after the signal.
    if (this.exitCode === null && this.signalCode === null) {
      setImmediate(() => this.finish(null, (name ?? 'SIGTERM') as NodeJS.Signals));
    }
    return true;
  }

  /** What a real child does when it goes away. */
  finish(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
  }
}

describe('CloudflaredTunnel', () => {
  let dir: string;
  let binDir: string;
  let children: FakeChild[];
  let spawnCalls: { cmd: string; args: readonly string[] }[];
  let spawnImpl: typeof spawn;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'tt-cf-'));
    binDir = path.join(dir, 'bin');
    // A fake executable in binDir, so findOrInstallBinary never downloads.
    await mkdir(binDir, { recursive: true });
    const binName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
    await writeFile(path.join(binDir, binName), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    children = [];
    spawnCalls = [];
    spawnImpl = ((cmd: string, args: readonly string[]) => {
      spawnCalls.push({ cmd, args });
      const child = new FakeChild();
      children.push(child);
      return child as unknown as ChildProcess;
    }) as unknown as typeof spawn;
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function tunnel(overrides: { startTimeoutMs?: number } = {}): {
    provider: CloudflaredTunnel;
    lines: string[];
  } {
    const lines: string[] = [];
    const provider = new CloudflaredTunnel({
      binDir,
      spawnImpl,
      env: { PATH: '' },
      log: (line) => lines.push(line),
      ...overrides,
    });
    return { provider, lines };
  }

  /** Waits for the provider to have spawned its child. */
  async function firstChild(): Promise<FakeChild> {
    for (let i = 0; i < 200 && children.length === 0; i += 1) {
      await new Promise((r) => setImmediate(r));
    }
    const child = children[0];
    if (!child) throw new Error('no child was spawned');
    return child;
  }

  it('resolves with the URL cloudflared prints on stderr', async () => {
    const { provider, lines } = tunnel();
    const started = provider.start('http://127.0.0.1:4747');
    const child = await firstChild();
    child.stderr.write(`${BANNER.slice(0, 2).join('\n')}\n`);
    child.stderr.write(`${BANNER.slice(2).join('\n')}\n`);

    await expect(started).resolves.toEqual({ public_url: 'https://abc-def-ghi.trycloudflare.com' });
    expect(provider.current()).toEqual({ public_url: 'https://abc-def-ghi.trycloudflare.com' });
    expect(spawnCalls[0]?.cmd).toBe(path.join(binDir, 'cloudflared'));
    expect(spawnCalls[0]?.args).toEqual([
      'tunnel',
      '--url',
      'http://127.0.0.1:4747',
      '--no-autoupdate',
    ]);
    expect(lines.some((l) => l.includes('trycloudflare.com'))).toBe(true);
    await provider.stop();
  });

  it('also reads the URL from stdout', async () => {
    const { provider } = tunnel();
    const started = provider.start('http://127.0.0.1:4747');
    const child = await firstChild();
    child.stdout.write('|  https://out-stream-here.trycloudflare.com  |\n');
    await expect(started).resolves.toEqual({
      public_url: 'https://out-stream-here.trycloudflare.com',
    });
    await provider.stop();
  });

  it('is idempotent: a second start returns the live tunnel without spawning again', async () => {
    const { provider } = tunnel();
    const started = provider.start('http://127.0.0.1:4747');
    (await firstChild()).stderr.write(`${BANNER[2] as string}\n`);
    const first = await started;

    const second = await provider.start('http://127.0.0.1:4747');
    expect(second).toEqual(first);
    expect(spawnCalls).toHaveLength(1);
    await provider.stop();
  });

  it('shares one in-flight promise across concurrent starts', async () => {
    const { provider } = tunnel();
    const a = provider.start('http://127.0.0.1:4747');
    const b = provider.start('http://127.0.0.1:4747');
    (await firstChild()).stderr.write(`${BANNER[2] as string}\n`);
    expect(await a).toEqual(await b);
    expect(spawnCalls).toHaveLength(1);
    await provider.stop();
  });

  it('stop() terminates the child and clears current(); it is idempotent', async () => {
    const { provider } = tunnel();
    const started = provider.start('http://127.0.0.1:4747');
    const child = await firstChild();
    child.stderr.write(`${BANNER[2] as string}\n`);
    await started;

    await provider.stop();
    expect(child.signals).toContain('SIGTERM');

    expect(provider.current()).toBeUndefined();
    await expect(provider.stop()).resolves.toBeUndefined();
  });

  it('rejects and kills the child when no URL appears before the timeout', async () => {
    const { provider } = tunnel({ startTimeoutMs: 50 });
    const started = provider.start('http://127.0.0.1:4747');
    const child = await firstChild();
    child.stderr.write('2026-09-09T12:00:00Z INF Requesting new quick Tunnel...\n');

    await expect(started).rejects.toThrow(/did not report a trycloudflare\.com URL within 50 ms/);
    expect(child.signals).toContain('SIGTERM');
    expect(provider.current()).toBeUndefined();
    await provider.stop();
  });

  it('rejects when the child exits before printing a URL', async () => {
    const { provider } = tunnel();
    const started = provider.start('http://127.0.0.1:4747');
    const child = await firstChild();
    child.finish(1);
    await expect(started).rejects.toThrow(/exited before printing a tunnel URL \(code 1\)/);
    expect(provider.current()).toBeUndefined();
  });

  it('clears current() and logs once when the child dies later', async () => {
    const { provider, lines } = tunnel();
    const started = provider.start('http://127.0.0.1:4747');
    const child = await firstChild();
    child.stderr.write(`${BANNER[2] as string}\n`);
    await started;

    child.finish(137);
    expect(provider.current()).toBeUndefined();
    expect(lines.filter((l) => l.includes('tunnel exited'))).toHaveLength(1);

    // A later start is a fresh tunnel, not the dead one.
    const again = provider.start('http://127.0.0.1:4747');
    const next = await (async (): Promise<FakeChild> => {
      for (let i = 0; i < 200 && children.length < 2; i += 1) {
        await new Promise((r) => setImmediate(r));
      }
      const c = children[1];
      if (!c) throw new Error('no second child');
      return c;
    })();
    next.stderr.write('|  https://second-tunnel-here.trycloudflare.com  |\n');
    await expect(again).resolves.toEqual({
      public_url: 'https://second-tunnel-here.trycloudflare.com',
    });
    await provider.stop();
  });
});
