// The Release screen in the built UI against the real server on fixture repos, with a
// fake git (writes allowed, nothing real runs) and a fake answer from GitHub for the
// deploy: start a ratings release, the automatic steps, the commit and push buttons in
// order, the finished release in the history; and the health panel.

import { test, expect } from '@playwright/test';
import http from 'node:http';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULTS, DESK_ROOT } from '../../src/core/config.js';
import { createKeys } from '../../src/core/keys.js';
import { startServer } from '../../src/server/start.js';
import { createFakeGit } from '../../src/core/fake-git.js';

const realRates = path.resolve(DESK_ROOT, DEFAULTS.ratesRepo);
let tmp, desk, cookie, fake;

test.beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), 'drxdesk-ui-release-'));
  const rates = path.join(tmp, 'rates');
  const media = path.join(tmp, 'media');
  mkdirSync(path.join(rates, 'data', 'generated'), { recursive: true });
  mkdirSync(path.join(rates, 'data', 'cache', 'omdb'), { recursive: true });
  mkdirSync(path.join(rates, 'scripts', 'desk'), { recursive: true });
  mkdirSync(media, { recursive: true });
  cpSync(path.join(realRates, 'shared'), path.join(rates, 'shared'), { recursive: true });
  cpSync(
    path.join(realRates, 'scripts', 'desk', 'resolve.mjs'),
    path.join(rates, 'scripts', 'desk', 'resolve.mjs'),
  );
  // The build stamps meta.json, as the real one does.
  writeFileSync(
    path.join(rates, 'scripts', 'build-data.mjs'),
    "import fs from 'node:fs';\nfs.writeFileSync('data/generated/meta.json', JSON.stringify({ generatedAt: new Date().toISOString() }));\nconsole.log('built');\n",
  );
  writeFileSync(path.join(rates, 'data', 'cache', 'omdb', 'a.json'), '{}');
  const lib = await import(pathToFileURL(path.join(realRates, 'shared', 'ratings.mjs')).href);
  const five = { title: 'Five', year: 1999, tmdbId: 5, scores: [4, 4, 4, 4, 4, 4, 4, 4, 4, 4] };
  writeFileSync(path.join(rates, 'data', 'ratings.json'), lib.serializeRatings([five]));
  writeFileSync(
    path.join(rates, 'data', 'generated', 'movies.json'),
    JSON.stringify([
      { id: 5, title: 'Five', year: 1999, slug: 'five-1999-5', myRating: {}, omdb: {} },
      { id: 900, title: 'New One', year: 2024, slug: 'new-one-2024-900', myRating: {}, omdb: {} },
    ]),
  );
  writeFileSync(path.join(rates, 'data', 'generated', 'meta.json'), '{}');
  writeFileSync(path.join(media, 'stills.json'), JSON.stringify({ version: 1, films: {} }));
  fake = createFakeGit({
    [rates]: { ignore: ['data/cache/'], url: 'https://github.com/owner/rates.git' },
    [media]: { url: 'https://github.com/owner/media.git' },
  });
  writeFileSync(
    path.join(rates, 'data', 'ratings.json'),
    lib.serializeRatings([
      five,
      { title: 'New One', year: 2024, tmdbId: 900, scores: [5, 5, 5, 5, 5, 4, 4, 4, 4, 4] },
    ]),
  );
  const fetchImpl = async (url) => {
    if (String(url).startsWith('https://api.github.com/repos/owner/rates/actions/runs'))
      return Response.json({
        workflow_runs: [
          {
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/owner/rates/actions/runs/7',
          },
        ],
      });
    throw new Error(`unexpected fetch ${url}`);
  };
  desk = await startServer({
    config: { dataDir: path.join(tmp, 'desk'), ratesRepo: rates, mediaRepo: media, port: 0 },
    keys: createKeys({}),
    port: 0,
    gitStub: { exec: fake.exec, env: { DRXDESK_ALLOW_GIT_WRITE: '1' } },
    releaseOptions: { fetchImpl },
  });
  const set = await new Promise((resolve) =>
    http.get(desk.launchUrl(), (res) => (res.resume(), resolve(res.headers['set-cookie'][0]))),
  );
  const [name, value] = set.split(';')[0].split('=');
  cookie = { name, value, url: desk.url };
});
test.afterAll(async () => {
  await desk.close();
  rmSync(tmp, { recursive: true, force: true });
});

test('a ratings release: automatic steps, then commit and push in order', async ({ page }) => {
  await page.context().addCookies([cookie]);
  await page.route('**/api/overview', (r) => r.fulfill({ status: 404, body: '{}' }));
  await page.goto(`${desk.url}#/release`);
  await expect(page.getByRole('heading', { name: 'Release', exact: true })).toBeVisible();
  // The test server allows git writes through the fake; the real launcher decides this.
  await expect(page.getByTestId('rehearsal')).toHaveCount(0);
  const out = page.getByTestId('candidates');
  await expect(out).toContainText('New film');
  await expect(out).toContainText('New One');
  await out.getByRole('button', { name: 'Start release' }).click();

  const step = (id) => page.locator(`[data-step=${id}]`);
  await expect(step('rc').getByTestId('step-button')).toHaveText('Commit DrXRates', {
    timeout: 20_000,
  });
  await expect(step('pre')).toHaveClass(/done/);
  await expect(step('pub')).toHaveClass(/skip/);
  await expect(step('data')).toHaveClass(/done/);
  await expect(step('churn')).toHaveClass(/done/);
  expect(fake.writes()).toEqual([]);

  // The commit title is editable; the details list the film.
  const title = page.getByLabel('DrXRates commit title');
  await expect(title).toHaveValue('Update ratings');
  await expect(page.getByLabel('DrXRates commit details')).toHaveValue('- Add: New One (2024)');

  await step('rc').getByTestId('step-button').click();
  await expect(step('rp').getByTestId('step-button')).toHaveText('Push DrXRates');
  expect(fake.writes().map((w) => w.slice(0, 2))).toEqual([
    ['rates', 'add'],
    ['rates', 'commit'],
  ]);
  await step('rp').getByTestId('step-button').click();
  await expect(page.getByText('Release finished')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Earlier releases')).toBeVisible();
  await expect(page.getByRole('link', { name: 'deploy' })).toHaveAttribute(
    'href',
    'https://github.com/owner/rates/actions/runs/7',
  );
  expect(fake.writes().map((w) => w.slice(0, 2))).toEqual([
    ['rates', 'add'],
    ['rates', 'commit'],
    ['rates', 'push'],
  ]);
});

test('the health panel shows repos, OMDb cache, disk and the last release', async ({ page }) => {
  await page.context().addCookies([cookie]);
  await page.route('**/api/overview', (r) => r.fulfill({ status: 404, body: '{}' }));
  await page.goto(`${desk.url}#/drafts`);
  await page.getByRole('button', { name: /health/i }).click();
  const panel = page.locator('#health-panel');
  await expect(panel).toContainText('DrXRates');
  await expect(panel).toContainText('OMDb cache');
  await expect(panel).toContainText('1 answers');
  await expect(panel).toContainText(/Disk \(DrXDesk\)/);
  await expect(panel).toContainText(/Last: done/);
  await expect(panel).toContainText('missing from DrXRates/.env');
});
