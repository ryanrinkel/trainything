import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const at = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url));

/**
 * The website's demo queue at /try: the reviewer UI from `src/ui`, built with
 * two of its modules swapped for the ones in `site/try-src` -- the API client
 * (answered in the page from a five-card deck) and the Done screen (which
 * adds the agent's readback under the real one). `src/` is not touched and
 * does not know the demo exists.
 *
 * The swap is by resolved file path, not by import text, so it holds however
 * a module spells the import. The demo's Done imports the real Done, so that
 * one importer is let through.
 */
function swapForDemo(): Plugin {
  const swaps = new Map<string, string>([
    [at('./src/ui/api.ts'), at('./site/try-src/api.ts')],
    [at('./src/ui/screens/Done.tsx'), at('./site/try-src/Done.tsx')],
  ]);
  return {
    name: 'trainything-try-swap',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (importer === undefined) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (resolved === null) return null;
      const swap = swaps.get(resolved.id);
      if (swap === undefined || importer === swap) return null;
      return swap;
    },
  };
}

export default defineConfig({
  root: 'site/try-src',
  base: '/try/',
  publicDir: false,
  plugins: [swapForDemo(), react()],
  build: {
    outDir: '../public/try',
    emptyOutDir: true,
    sourcemap: false,
  },
});
