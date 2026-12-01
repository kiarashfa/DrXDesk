// Browser tests of the built UI. Each test file starts the real server (static files,
// security headers) and answers the API calls itself, so no repo is read or written.
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export default defineConfig({
  testDir: path.join(repo, 'tests', 'ui'),
  testMatch: '**/*.spec.js',
  // Failure screenshots and traces go to the temp folder, not the repo.
  outputDir: path.join(tmpdir(), 'drxdesk-playwright'),
  timeout: 30_000,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: { browserName: 'chromium', headless: true, viewport: { width: 1360, height: 900 } },
});
