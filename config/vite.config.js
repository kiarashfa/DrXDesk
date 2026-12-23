// Build and test configuration. The UI lives in src/ui and builds to dist/, which the
// local server serves; tests run from the repository root.
//
// "$rates" points at the ratings repo's shared modules (criteria, totals, score
// formatting, slugs), so the browser uses exactly the site's code instead of a copy.
//
// Mode "demo" (npm run build:demo) builds the online demo into dist-demo/: the same
// interface, answered in the browser by src/ui/demo/server.js instead of the server.

import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function ratesRepo() {
  const local = path.join(repo, 'data', 'config.local.json');
  let rel = '../DrXRates';
  if (existsSync(local)) {
    try {
      rel = JSON.parse(readFileSync(local, 'utf8')).ratesRepo ?? rel;
    } catch {
      // a broken local config is reported by the app itself
    }
  }
  return path.resolve(repo, rel);
}
const ratesShared = path.join(ratesRepo(), 'shared');

export default defineConfig(({ mode }) => ({
  root: path.join(repo, 'src/ui'),
  base: './',
  // All Svelte options live here; there is no separate svelte.config.js.
  plugins: [svelte({ configFile: false })],
  resolve: { alias: { $rates: ratesShared } },
  server: { fs: { allow: [repo, ratesShared] } },
  build: {
    outDir: path.join(repo, mode === 'demo' ? 'dist-demo' : 'dist'),
    emptyOutDir: true,
    // Every asset stays a file: the server's Content Security Policy allows no data: fonts.
    assetsInlineLimit: 0,
    // The demo carries its data snapshot in one chunk.
    chunkSizeWarningLimit: mode === 'demo' ? 1000 : 500,
    // The demo also builds its 404 page (GitHub Pages serves dist-demo/404.html for a miss).
    rollupOptions:
      mode === 'demo'
        ? {
            input: {
              main: path.join(repo, 'src/ui/index.html'),
              404: path.join(repo, 'src/ui/404.html'),
            },
          }
        : undefined,
  },
  test: {
    root: repo,
    include: ['tests/unit/**/*.test.js'],
    setupFiles: [path.join(repo, 'tests/unit/setup.js')],
    testTimeout: 20_000,
  },
}));
