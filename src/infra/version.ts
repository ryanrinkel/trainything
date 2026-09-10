/**
 * Package version and package root, read at runtime by walking up from this
 * module to the nearest `package.json`.
 *
 * Runtime rather than a build-time `define` so the same code path works from
 * `dist/` (where the parent directory is the package root) and from `src/`
 * under vitest (where the walk finds the repository root).
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function findPackageJson(from: string): string | undefined {
  let dir = from;
  for (;;) {
    const candidate = path.join(dir, 'package.json');
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgJson = findPackageJson(here);

/** Absolute path to the package root, or the directory of this module. */
export const packageRoot: string = pkgJson ? path.dirname(pkgJson) : here;

export const version: string = (() => {
  if (!pkgJson) return '0.0.0';
  try {
    const parsed: unknown = JSON.parse(readFileSync(pkgJson, 'utf8'));
    if (typeof parsed === 'object' && parsed !== null) {
      const v = (parsed as Record<string, unknown>)['version'];
      if (typeof v === 'string') return v;
    }
  } catch {
    /* fall through */
  }
  return '0.0.0';
})();
