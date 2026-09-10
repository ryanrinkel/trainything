/**
 * `~/.trainything` — the one directory (design §11.1).
 *
 *   trainything.db  blobs/  bin/  config.json  server.pid  server.log
 *
 * `TRAINYTHING_HOME` overrides the location. `config.json` holds the owner
 * bearer token and the reviewer-cookie secret, generated on first run and
 * written 0600 (design §11.4).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newSecret } from '../core/ids.js';

export interface HomeConfig {
  owner_token: string;
  cookie_secret: string;
  port?: number;
  base_url?: string;
}

export interface Home {
  dir: string;
  dbPath: string;
  blobsDir: string;
  binDir: string;
  pidFile: string;
  logFile: string;
  configPath: string;
  config: HomeConfig;
}

export function resolveHome(): string {
  const override = process.env['TRAINYTHING_HOME'];
  if (override && override.length > 0) return path.resolve(override);
  return path.join(os.homedir(), '.trainything');
}

function configPathFor(dir: string): string {
  return path.join(dir, 'config.json');
}

function parseConfig(raw: string): HomeConfig | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const o = parsed as Record<string, unknown>;
  if (typeof o['owner_token'] !== 'string' || typeof o['cookie_secret'] !== 'string') return undefined;
  const config: HomeConfig = { owner_token: o['owner_token'], cookie_secret: o['cookie_secret'] };
  if (typeof o['port'] === 'number') config.port = o['port'];
  if (typeof o['base_url'] === 'string') config.base_url = o['base_url'];
  return config;
}

/** Reads config.json from `dir`, or undefined when it is absent or unusable. */
export function readConfig(dir: string = resolveHome()): HomeConfig | undefined {
  const file = configPathFor(dir);
  if (!existsSync(file)) return undefined;
  return parseConfig(readFileSync(file, 'utf8'));
}

function writeConfig(file: string, config: HomeConfig): void {
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  // writeFileSync's `mode` is subject to umask and is ignored when the file
  // already exists, so assert the mode explicitly.
  chmodSync(file, 0o600);
}

/** Creates the home directory tree and config on first use; idempotent. */
export function ensureHome(dir: string = resolveHome()): Home {
  const blobsDir = path.join(dir, 'blobs');
  const binDir = path.join(dir, 'bin');
  mkdirSync(dir, { recursive: true });
  mkdirSync(blobsDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });

  const configPath = configPathFor(dir);
  let config = readConfig(dir);
  if (!config) {
    config = { owner_token: newSecret(), cookie_secret: newSecret() };
    writeConfig(configPath, config);
  } else {
    chmodSync(configPath, 0o600);
  }

  return {
    dir,
    dbPath: path.join(dir, 'trainything.db'),
    blobsDir,
    binDir,
    pidFile: path.join(dir, 'server.pid'),
    logFile: path.join(dir, 'server.log'),
    configPath,
    config,
  };
}
