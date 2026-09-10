/**
 * The daemon: detached `trainything serve`, a pidfile, a log file (design §8.2,
 * plan P1 "Daemon").
 *
 * "It just works" means the owner never starts a server by hand. The CLI and
 * the MCP server both call this through client.ts when `/health` is down and
 * the base URL is local. Linux and macOS are the supported targets; Windows is
 * best effort (plan §8 risks).
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureHome } from './home.js';
import { packageRoot } from './version.js';

/**
 * The `trainything` CLI entry to re-exec. In a published package this module is
 * bundled into `dist/`, so `./cli.js` next to it is the entry. Running from
 * source there is no sibling, so fall back to the repository's build output.
 */
export function cliEntryPath(): string {
  const sibling = fileURLToPath(new URL('./cli.js', import.meta.url));
  if (existsSync(sibling)) return sibling;
  return path.join(packageRoot, 'dist', 'cli.js');
}

/**
 * Spawns a detached server and writes its pid to `<home>/server.pid`. Returns
 * as soon as the child exists — waiting for `/health` is the caller's job
 * (client.ts does it), because only the caller knows how long it may block.
 */
export async function spawnDaemon(opts: {
  port: number;
  bind?: string;
  home: string;
  cliPath?: string;
}): Promise<{ pid: number }> {
  const home = ensureHome(opts.home);
  const bind = opts.bind ?? '127.0.0.1';
  const cliPath = opts.cliPath ?? cliEntryPath();

  // Append, never truncate: a restart must not throw away the log that
  // explains why the last one died.
  const log = openSync(home.logFile, 'a');
  try {
    const child = spawn(
      process.execPath,
      [cliPath, 'serve', '--port', String(opts.port), '--bind', bind],
      {
        detached: true,
        stdio: ['ignore', log, log],
        env: { ...process.env, TRAINYTHING_HOME: home.dir },
        windowsHide: true,
      },
    );
    child.unref();
    if (child.pid === undefined) {
      throw new Error(`failed to spawn ${cliPath}: no pid`);
    }
    writeFileSync(home.pidFile, `${child.pid}\n`, { mode: 0o600 });
    return { pid: child.pid };
  } finally {
    closeSync(log);
  }
}

export function readPid(pidFile: string): number | undefined {
  let raw: string;
  try {
    raw = readFileSync(pidFile, 'utf8');
  } catch {
    return undefined;
  }
  const pid = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  return pid;
}

/** Signal 0 asks "could I signal this process?" without sending anything. */
export function isRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to someone else.
    return (err as NodeJS.ErrnoException | undefined)?.code === 'EPERM';
  }
}

/**
 * Stops the daemon recorded in `<home>/server.pid`. True when a running
 * process was signalled; false when there was nothing to stop. The pidfile is
 * removed either way — a stale one is worse than none.
 */
export async function stopDaemon(home: string): Promise<boolean> {
  const pidFile = path.join(path.resolve(home), 'server.pid');
  const pid = readPid(pidFile);
  let stopped = false;
  if (pid !== undefined && isRunning(pid)) {
    try {
      process.kill(pid, 'SIGTERM');
      stopped = true;
    } catch {
      stopped = false;
    }
  }
  rmSync(pidFile, { force: true });
  return stopped;
}
