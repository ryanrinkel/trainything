/**
 * Plan §4's seam rule, enforced: `src/core/**` is pure app logic and may not
 * reach for infra or for Node's filesystem / database / process modules.
 * `node:path` is allowed (string manipulation); `node:crypto` is not, because
 * core uses Web Crypto so it stays runtime-agnostic (see core/ids.ts).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CORE_DIR = fileURLToPath(new URL('../../src/core', import.meta.url));

const FORBIDDEN_EXACT = new Set([
  'node:fs',
  'node:fs/promises',
  'fs',
  'fs/promises',
  'node:sqlite',
  'node:child_process',
  'child_process',
  'node:crypto',
  'crypto',
  'node:os',
  'os',
]);

function isForbidden(specifier: string): boolean {
  if (FORBIDDEN_EXACT.has(specifier)) return true;
  // Any hop into infra, however it is spelled.
  if (/(^|\/)infra(\/|$)/.test(specifier)) return true;
  if (specifier.includes('src/infra')) return true;
  return false;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (full.endsWith('.ts')) out.push(full);
  }
  return out;
}

const SPECIFIER_PATTERNS = [
  /\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /^\s*import\s+['"]([^'"]+)['"]/gm,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

function importsOf(source: string): string[] {
  const found: string[] = [];
  for (const pattern of SPECIFIER_PATTERNS) {
    for (const match of source.matchAll(pattern)) {
      const spec = match[1];
      if (spec !== undefined) found.push(spec);
    }
  }
  return found;
}

describe('core/infra seam', () => {
  const files = walk(CORE_DIR);

  it('finds core files to check', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files.map((f) => [path.relative(CORE_DIR, f), f] as const))(
    'src/core/%s imports nothing from infra or Node I/O',
    (_rel, file) => {
      const offenders = importsOf(readFileSync(file, 'utf8')).filter(isForbidden);
      expect(offenders).toEqual([]);
    },
  );
});
