// Build and test configuration. The UI lives in src/ui and builds to dist/, which the
// local server serves; tests run from the repository root.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export default defineConfig({
  root: path.join(repo, 'src/ui'),
  base: './',
  // All Svelte options live here; there is no separate svelte.config.js.
  plugins: [svelte({ configFile: false })],
  build: {
    outDir: path.join(repo, 'dist'),
    emptyOutDir: true,
    // Every asset stays a file: the server's Content Security Policy allows no data: fonts.
    assetsInlineLimit: 0,
  },
  test: {
    root: repo,
    include: ['tests/**/*.test.js'],
    setupFiles: [path.join(repo, 'tests/setup.js')],
    testTimeout: 20_000,
  },
});
