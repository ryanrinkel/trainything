import { defineConfig } from 'tsdown';

export default defineConfig({
  // Named entries so every bundle lands flat in dist/ — `dist/main.js` must sit
  // next to `dist/ui/` for the SPA lookup in server/main.ts to work.
  entry: {
    cli: 'src/cli.ts',
    main: 'src/server/main.ts',
    mcp: 'src/mcp.ts',
  },
  outDir: 'dist',
  format: 'esm',
  platform: 'node',
  target: 'node22',
  // package.json is `type: module`, so ESM output keeps the .js extension and
  // `bin: dist/cli.js` resolves.
  fixedExtension: false,
  shims: true,
  clean: true,
  dts: false,
});
