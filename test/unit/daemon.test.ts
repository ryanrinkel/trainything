/**
 * Pidfile plumbing (plan P1 "Daemon"). Spawning a real detached server is the
 * e2e script's job; these are the pure parts.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cliEntryPath, isRunning, readPid, stopDaemon } from '../../src/infra/daemon.js';

/** Above the Linux and macOS pid_max ceilings, so it can never be a live process. */
const IMPOSSIBLE_PID = 4_194_305;

describe('daemon pidfile', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'tt-daemon-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reads a pid, trimming whitespace', async () => {
    const file = path.join(dir, 'server.pid');
    await writeFile(file, `${process.pid}\n`);
    expect(readPid(file)).toBe(process.pid);
  });

  it('returns undefined for a missing or unusable pidfile', async () => {
    expect(readPid(path.join(dir, 'nope.pid'))).toBeUndefined();
    const junk = path.join(dir, 'junk.pid');
    await writeFile(junk, 'not a pid\n');
    expect(readPid(junk)).toBeUndefined();
    const negative = path.join(dir, 'negative.pid');
    await writeFile(negative, '-1\n');
    expect(readPid(negative)).toBeUndefined();
  });

  it('knows this process is running and an impossible one is not', () => {
    expect(isRunning(process.pid)).toBe(true);
    expect(isRunning(IMPOSSIBLE_PID)).toBe(false);
    expect(isRunning(0)).toBe(false);
  });

  it('stopDaemon reports nothing to stop and clears a stale pidfile', async () => {
    await writeFile(path.join(dir, 'server.pid'), `${IMPOSSIBLE_PID}\n`);
    await expect(stopDaemon(dir)).resolves.toBe(false);
    expect(readPid(path.join(dir, 'server.pid'))).toBeUndefined();
    // Idempotent with no pidfile at all.
    await expect(stopDaemon(dir)).resolves.toBe(false);
  });

  it('names a cli entry that ends in dist/cli.js', () => {
    expect(cliEntryPath().endsWith(path.join('dist', 'cli.js'))).toBe(true);
  });
});
