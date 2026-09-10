/**
 * `TunnelProvider` over a cloudflared quick tunnel (design §11.1 Tunnel row,
 * §11.2, plan §5 P4).
 *
 * The binary is looked up on `PATH` first, then in `~/.trainything/bin`, and
 * only then downloaded from the GitHub `latest` release — the order the plan's
 * risk row ("cloudflared download breaks") asks for. Every failure names the
 * manual install path so a broken download is a nuisance, not a dead end.
 *
 * Quick tunnels get a fresh random `*.trycloudflare.com` hostname on every
 * start, so tunnel lifetime = daemon lifetime (design §14 q5): the provider
 * holds one child process and hands the same URL back to repeat `start` calls.
 *
 * This is an infra implementation, so `fs` / `child_process` live here and
 * nowhere above it (design §11.2). `fetchImpl` / `spawnImpl` keep it testable
 * without the network.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, createWriteStream, existsSync, statSync } from 'node:fs';
import { chmod, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { TunnelProvider } from '../core/tunnel.js';

/** Named in every error so a failed download is always recoverable by hand. */
export const MANUAL_INSTALL_URL =
  'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/';

const RELEASE_BASE = 'https://github.com/cloudflare/cloudflared/releases/latest/download';

const DEFAULT_START_TIMEOUT_MS = 45_000;
const STOP_GRACE_MS = 5_000;
const VERSION_CHECK_TIMEOUT_MS = 20_000;
/** Keep enough recent output to make a start failure diagnosable. */
const TAIL_LINES = 12;

export interface CloudflaredOptions {
  /** Where a downloaded binary lands — `Home.binDir` in production. */
  binDir: string;
  fetchImpl?: typeof fetch;
  spawnImpl?: typeof spawn;
  /** Environment for the `PATH` lookup and for the spawned child. */
  env?: NodeJS.ProcessEnv;
  startTimeoutMs?: number;
  /** Every cloudflared output line. Default: `[cloudflared] ` on stderr while starting. */
  log?: (line: string) => void;
}

function installHint(what: string): Error {
  return new Error(
    `${what}: install cloudflared and put it on PATH or in the bin directory; see ${MANUAL_INSTALL_URL}`,
  );
}

/** The first `https://<sub>.trycloudflare.com` in a chunk of cloudflared output. */
export function parseTunnelUrl(chunk: string): string | undefined {
  const match = /https:\/\/[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.trycloudflare\.com/i.exec(chunk);
  return match ? match[0] : undefined;
}

/**
 * The GitHub release asset for a platform/arch pair. Linux and Windows publish
 * bare binaries; macOS only ships a `.tgz`, which is why the caller has to
 * extract (see `findOrInstallBinary`).
 */
export function releaseAssetName(
  platform: NodeJS.Platform | string = process.platform,
  arch: string = process.arch,
): string {
  const table: Record<string, string> = {
    'linux/x64': 'cloudflared-linux-amd64',
    'linux/arm64': 'cloudflared-linux-arm64',
    'darwin/x64': 'cloudflared-darwin-amd64.tgz',
    'darwin/arm64': 'cloudflared-darwin-arm64.tgz',
    'win32/x64': 'cloudflared-windows-amd64.exe',
  };
  const asset = table[`${platform}/${arch}`];
  if (!asset) {
    throw new Error(
      `no cloudflared release asset for ${platform}/${arch}: install cloudflared and put it on PATH or in the bin directory; see ${MANUAL_INSTALL_URL}`,
    );
  }
  return asset;
}

function binaryName(platform: NodeJS.Platform | string = process.platform): string {
  return platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
}

function isExecutableFile(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
  } catch {
    return false;
  }
  if (process.platform === 'win32') return true; // no X_OK bit on Windows
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** `cloudflared` on `PATH`, checked entry by entry (`.exe` too on Windows). */
function findOnPath(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env['PATH'] ?? env['Path'] ?? env['path'] ?? '';
  if (raw.length === 0) return undefined;
  const names = process.platform === 'win32' ? ['cloudflared.exe', 'cloudflared'] : ['cloudflared'];
  for (const entry of raw.split(path.delimiter)) {
    if (entry.length === 0) continue;
    for (const name of names) {
      const candidate = path.join(entry, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

/**
 * Integrity, step 1: does the release publish a checksum for this asset?
 *
 * Checked at runtime rather than assumed: as of the 2026.9.0 release (verified
 * against api.github.com on 2026-09-09) cloudflared publishes **no** checksum
 * asset at all — no `<asset>.sha256`, no `checksums.txt`, no `SHA256SUMS`, only
 * the binaries and OS packages. If Cloudflare starts publishing one, this picks
 * it up with no code change; when there is none, `findOrInstallBinary` falls
 * back to executing the download (`--version`) as the integrity check.
 */
async function fetchPublishedSha256(
  assetUrl: string,
  fetchImpl: typeof fetch,
): Promise<string | undefined> {
  let res: Response;
  try {
    res = await fetchImpl(`${assetUrl}.sha256`, { redirect: 'follow' });
  } catch {
    return undefined; // no checksum reachable → fall back to --version
  }
  if (!res.ok) {
    // Drain so the socket is not left open on a 404 body.
    await res.arrayBuffer().catch(() => undefined);
    return undefined;
  }
  const text = await res.text().catch(() => '');
  const hex = /\b[0-9a-f]{64}\b/i.exec(text);
  return hex ? hex[0].toLowerCase() : undefined;
}

/** Runs `<bin> --version`; the integrity check when no checksum is published. */
async function runVersion(
  bin: string,
  opts: CloudflaredOptions,
): Promise<{ ok: boolean; output: string }> {
  const spawnFn = opts.spawnImpl ?? spawn;
  return new Promise((resolve) => {
    let output = '';
    let settled = false;
    let child: ChildProcess;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, output: output.trim() });
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      finish(false);
    }, VERSION_CHECK_TIMEOUT_MS);
    timer.unref?.();
    try {
      child = spawnFn(bin, ['--version'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: opts.env ?? process.env,
      });
    } catch {
      finish(false);
      return;
    }
    child.stdout?.on('data', (d: Buffer | string) => {
      output += String(d);
    });
    child.stderr?.on('data', (d: Buffer | string) => {
      output += String(d);
    });
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
  });
}

async function downloadTo(
  url: string,
  dest: string,
  fetchImpl: typeof fetch,
): Promise<{ bytes: number; sha256: string }> {
  let res: Response;
  try {
    res = await fetchImpl(url, { redirect: 'follow' });
  } catch (err) {
    throw installHint(`cloudflared download failed (${url}: ${(err as Error).message})`);
  }
  if (!res.ok || !res.body) {
    throw installHint(`cloudflared download failed (${url}: HTTP ${res.status})`);
  }
  const hash = createHash('sha256');
  let bytes = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      hash.update(chunk);
      bytes += chunk.length;
      cb(null, chunk);
    },
  });
  const body = Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>);
  await pipeline(body, meter, createWriteStream(dest, { mode: 0o755 }));
  return { bytes, sha256: hash.digest('hex') };
}

async function extractTgz(archive: string, into: string): Promise<void> {
  const code = await new Promise<number | null>((resolve) => {
    const child = spawn('tar', ['-xzf', archive, '-C', into], { stdio: 'ignore' });
    child.on('error', () => resolve(-1));
    child.on('close', (c) => resolve(c));
  });
  if (code !== 0) throw installHint(`could not extract ${path.basename(archive)} with tar`);
}

/**
 * The binary to run: `PATH`, then `<binDir>/cloudflared`, then a download from
 * the GitHub `latest` release into `<binDir>` (temp file + rename, `chmod 0755`).
 */
export async function findOrInstallBinary(opts: CloudflaredOptions): Promise<string> {
  const env = opts.env ?? process.env;

  const onPath = findOnPath(env);
  if (onPath) return onPath;

  const installed = path.join(opts.binDir, binaryName());
  if (existsSync(installed)) {
    if (!isExecutableFile(installed)) {
      await chmod(installed, 0o755).catch(() => undefined);
    }
    if (isExecutableFile(installed)) return installed;
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  const asset = releaseAssetName();
  const url = `${RELEASE_BASE}/${asset}`;
  await mkdir(opts.binDir, { recursive: true });

  const stamp = `${process.pid}-${Date.now()}`;
  const tmp = path.join(opts.binDir, `.cloudflared-download-${stamp}`);
  const scratch = path.join(opts.binDir, `.cloudflared-unpack-${stamp}`);
  let staged = tmp;
  try {
    const expected = await fetchPublishedSha256(url, fetchImpl);
    const { sha256 } = await downloadTo(url, tmp, fetchImpl);
    if (expected && expected !== sha256) {
      throw installHint(
        `cloudflared download failed checksum (expected ${expected}, got ${sha256})`,
      );
    }

    if (asset.endsWith('.tgz')) {
      await mkdir(scratch, { recursive: true });
      await extractTgz(tmp, scratch);
      const unpacked = path.join(scratch, 'cloudflared');
      if (!existsSync(unpacked)) {
        throw installHint(`${asset} did not contain a cloudflared binary`);
      }
      staged = unpacked;
    }

    await chmod(staged, 0o755);
    await rename(staged, installed);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined);
    await rm(scratch, { force: true, recursive: true }).catch(() => undefined);
    if (err instanceof Error && err.message.includes(MANUAL_INSTALL_URL)) throw err;
    throw installHint(`cloudflared install failed (${(err as Error).message})`);
  }
  await rm(tmp, { force: true }).catch(() => undefined);
  await rm(scratch, { force: true, recursive: true }).catch(() => undefined);

  // Integrity, step 2: the release publishes no checksum today, so prove the
  // download is a working cloudflared by running it before we trust it.
  const probe = await runVersion(installed, opts);
  if (!probe.ok) {
    await rm(installed, { force: true }).catch(() => undefined);
    throw installHint(
      `downloaded cloudflared did not run (${probe.output.split('\n')[0] ?? 'no output'})`,
    );
  }
  return installed;
}

export class CloudflaredTunnel implements TunnelProvider {
  readonly #opts: CloudflaredOptions;
  #child: ChildProcess | undefined;
  #live: { public_url: string } | undefined;
  #starting: Promise<{ public_url: string }> | undefined;
  /** True only between spawn and the URL appearing — gates the default logging. */
  #announcing = false;
  #tail: string[] = [];

  constructor(opts: CloudflaredOptions) {
    this.#opts = opts;
  }

  current(): { public_url: string } | undefined {
    return this.#live;
  }

  async start(localUrl: string): Promise<{ public_url: string }> {
    if (this.#live) return this.#live;
    if (this.#starting) return this.#starting;
    const attempt = this.#launch(localUrl);
    this.#starting = attempt;
    try {
      return await attempt;
    } finally {
      if (this.#starting === attempt) this.#starting = undefined;
    }
  }

  async stop(): Promise<void> {
    const child = this.#child;
    this.#child = undefined;
    this.#live = undefined;
    this.#announcing = false;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* already gone */
        }
        finish();
      }, STOP_GRACE_MS);
      timer.unref?.();
      child.once('exit', finish);
      try {
        child.kill('SIGTERM');
      } catch {
        finish();
      }
    });
  }

  #emit(line: string): void {
    this.#tail.push(line);
    if (this.#tail.length > TAIL_LINES) this.#tail.shift();
    if (this.#opts.log) {
      this.#opts.log(line);
      return;
    }
    // Default: narrate the startup, then go quiet — a quick tunnel logs every
    // request otherwise, and the daemon's log is not the place for that.
    if (this.#announcing) process.stderr.write(`[cloudflared] ${line}\n`);
  }

  #launch(localUrl: string): Promise<{ public_url: string }> {
    const timeoutMs = this.#opts.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
    return new Promise<{ public_url: string }>((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      const spawnFn = this.#opts.spawnImpl ?? spawn;

      const fail = (err: Error): void => {
        if (settled) return;
        settled = true;
        this.#announcing = false;
        if (timer) clearTimeout(timer);
        const child = this.#child;
        this.#child = undefined;
        if (child) {
          try {
            child.kill('SIGTERM');
          } catch {
            /* already gone */
          }
          const hard = setTimeout(() => {
            try {
              child.kill('SIGKILL');
            } catch {
              /* already gone */
            }
          }, STOP_GRACE_MS);
          hard.unref?.();
        }
        reject(err);
      };

      void findOrInstallBinary(this.#opts).then((bin) => {
        if (settled) return;
        let child: ChildProcess;
        this.#tail = [];
        this.#announcing = true;
        try {
          child = spawnFn(bin, ['tunnel', '--url', localUrl, '--no-autoupdate'], {
            stdio: ['ignore', 'pipe', 'pipe'],
            env: this.#opts.env ?? process.env,
          });
        } catch (err) {
          fail(installHint(`could not spawn cloudflared (${(err as Error).message})`));
          return;
        }
        this.#child = child;

        timer = setTimeout(() => {
          fail(
            new Error(
              `cloudflared did not report a trycloudflare.com URL within ${timeoutMs} ms` +
                (this.#tail.length > 0 ? `; last output: ${this.#tail.join(' / ')}` : ''),
            ),
          );
        }, timeoutMs);
        timer.unref?.();

        // The URL is printed inside a box of `|` and `+---` rules, on stderr in
        // current builds — so scan both streams rather than betting on one.
        const scan = (stream: NodeJS.ReadableStream | null): void => {
          if (!stream) return;
          let buffered = '';
          stream.on('data', (data: Buffer | string) => {
            buffered += String(data);
            const lines = buffered.split(/\r?\n/);
            buffered = lines.pop() ?? '';
            for (const line of lines) {
              if (line.trim().length > 0) this.#emit(line);
              const url = parseTunnelUrl(line);
              if (url && !settled) {
                settled = true;
                if (timer) clearTimeout(timer);
                this.#announcing = false;
                this.#live = { public_url: url };
                resolve(this.#live);
              }
            }
          });
          stream.on('error', () => undefined);
        };
        scan(child.stdout);
        scan(child.stderr);

        child.on('error', (err) => {
          fail(installHint(`cloudflared failed to run (${err.message})`));
        });

        child.on('exit', (code, signal) => {
          if (this.#child !== child) return; // stop() or a later start owns this
          this.#child = undefined;
          const how = signal ? `signal ${signal}` : `code ${String(code)}`;
          if (!settled) {
            fail(new Error(`cloudflared exited before printing a tunnel URL (${how})`));
            return;
          }
          if (this.#live) {
            this.#live = undefined;
            // One line, once: the public URL is gone and shares are dead links.
            const note = `tunnel exited (${how}); the public URL is no longer live`;
            if (this.#opts.log) this.#opts.log(note);
            else process.stderr.write(`[cloudflared] ${note}\n`);
          }
        });
      }, fail);
    });
  }
}
