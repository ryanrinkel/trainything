import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Two entries, one build (plan §12, "Tech"): the reviewer SPA (`index.html`)
 * and the owner dashboard (`owner.html`). They share the media components, the
 * markdown renderer and the style tokens, so Rollup puts the common code in a
 * chunk under `assets/` that both pages load. The server serves
 * `dist/ui/index.html` at `/r/:token` and `dist/ui/owner.html` at `/`.
 *
 * `base` stays default so Vite emits absolute `/assets/...` URLs — the
 * dashboard lives at `/` and at `/q/<slug>`, and a relative base would break
 * the deeper path.
 */
export default defineConfig({
  root: 'src/ui',
  plugins: [react()],
  build: {
    outDir: '../../dist/ui',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL('./src/ui/index.html', import.meta.url)),
        owner: fileURLToPath(new URL('./src/ui/owner.html', import.meta.url)),
      },
    },
  },
  server: {
    proxy: {
      '/api': { target: 'http://127.0.0.1:4747', changeOrigin: false },
    },
  },
});
