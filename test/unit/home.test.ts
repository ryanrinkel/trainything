import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureHome, readConfig, resolveHome } from '../../src/infra/home.js';

describe('home', () => {
  let dir: string;
  const previous = process.env['TRAINYTHING_HOME'];

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'tt-home-'));
    process.env['TRAINYTHING_HOME'] = path.join(dir, 'home');
  });

  afterEach(async () => {
    if (previous === undefined) delete process.env['TRAINYTHING_HOME'];
    else process.env['TRAINYTHING_HOME'] = previous;
    await rm(dir, { recursive: true, force: true });
  });

  it('honours TRAINYTHING_HOME', () => {
    expect(resolveHome()).toBe(path.join(dir, 'home'));
  });

  it('creates the tree and a 0600 config with secrets', async () => {
    const home = ensureHome();
    expect(home.dir).toBe(path.join(dir, 'home'));
    expect(home.dbPath).toBe(path.join(home.dir, 'trainything.db'));
    expect(home.blobsDir).toBe(path.join(home.dir, 'blobs'));
    expect(home.binDir).toBe(path.join(home.dir, 'bin'));
    expect(home.pidFile).toBe(path.join(home.dir, 'server.pid'));
    expect(home.logFile).toBe(path.join(home.dir, 'server.log'));
    expect(home.configPath).toBe(path.join(home.dir, 'config.json'));

    expect((await stat(home.blobsDir)).isDirectory()).toBe(true);
    expect((await stat(home.binDir)).isDirectory()).toBe(true);

    expect(home.config.owner_token).toMatch(/^[0-9a-f]{64}$/);
    expect(home.config.cookie_secret).toMatch(/^[0-9a-f]{64}$/);
    expect(home.config.owner_token).not.toBe(home.config.cookie_secret);

    const mode = (await stat(home.configPath)).mode & 0o777;
    // Windows has no permission bits; the profile folder's ACL does this job.
    if (process.platform !== 'win32') expect(mode).toBe(0o600);
  });

  it('reuses the tokens on a second call', () => {
    const first = ensureHome();
    const second = ensureHome();
    expect(second.config).toEqual(first.config);
    expect(readConfig(first.dir)).toEqual(first.config);
  });

  it('returns undefined for a home with no config', () => {
    expect(readConfig(path.join(dir, 'nothing-here'))).toBeUndefined();
  });
});
