// The online demo (npm run build:demo), served as static files the way GitHub Pages
// serves it, under /DrXDesk/: no API request ever leaves the page; a visitor can rate a
// new film, drop frames, apply the draft and run a release to the end, where every git
// step says what the desk would run; Reset clears it all.

import { test, expect } from '@playwright/test';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { DESK_ROOT } from '../../src/core/config.js';

const root = path.join(DESK_ROOT, 'dist-demo');
const snapshot = JSON.parse(
  readFileSync(path.join(DESK_ROOT, 'src/ui/demo/snapshot.json'), 'utf8'),
);
const ratedIds = new Set(snapshot.rated.flatMap((r) => (Array.isArray(r[2]) ? r[2] : [r[2]])));
const unrated = snapshot.catalog.find((f) => !ratedIds.has(f.id) && /^[A-Za-z ]+$/.test(f.title));

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};
let server, base;
test.beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (!p.startsWith('/DrXDesk/')) return void (res.writeHead(404), res.end());
    p = p.slice('/DrXDesk'.length);
    if (p.endsWith('/')) p += 'index.html';
    try {
      const body = await readFile(path.join(root, p));
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/DrXDesk/`;
});
test.afterAll(() => server.close());

async function open(page) {
  const api = [];
  page.on('request', (r) => r.url().includes('/api/') && api.push(r.url()));
  // Posters and published frames come from TMDB and the frame host; keep the test offline.
  await page.route(/image\.tmdb\.org|kiarashfa\.github\.io/, (r) =>
    r.fulfill({ status: 404, body: '' }),
  );
  await page.goto(base);
  await expect(page.getByRole('region', { name: 'About this demo' })).toBeVisible();
  return api;
}
const png = (seed) =>
  sharp({
    create: { width: 1280, height: 536, channels: 3, background: { r: seed * 60, g: 90, b: 140 } },
  })
    .composite([
      {
        input: Buffer.from(
          `<svg width="1280" height="536"><circle cx="${300 + seed * 250}" cy="268" r="120" fill="#fff"/></svg>`,
        ),
      },
    ])
    .png()
    .toBuffer();

test('a visitor rates a new film, drops frames, applies and releases, all in the browser', async ({
  page,
}) => {
  const api = await open(page);
  await expect(
    page.getByText(`${snapshot.rated.length.toLocaleString()} films rated`),
  ).toBeVisible();

  await page.getByRole('link', { name: 'Rate a new film' }).click();
  await page.getByLabel('Film title').fill(unrated.title);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.locator('.pcard').filter({ hasText: unrated.title }).first().click();
  await expect(page.locator('.pick h2')).toContainText(unrated.title);
  await page.getByTestId('flow-next').click();
  await page.keyboard.type('4434544345');
  await page.getByTestId('flow-next').click();

  await page.getByTestId('file-input').setInputFiles([
    { name: 'one.png', mimeType: 'image/png', buffer: await png(1) },
    { name: 'two.png', mimeType: 'image/png', buffer: await png(2) },
  ]);
  await expect(page.getByTestId('group').first().locator('.tile')).toHaveCount(2);
  await page.getByRole('button', { name: 'Encode now' }).click();
  await expect(page.getByText('All 2 frames encoded and ready')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('flow-next').click();
  await expect(page.getByTestId('replies').locator('img')).toHaveCount(2);
  await page.getByTestId('flow-next').click(); // Save draft

  await expect(page).toHaveURL(/#\/drafts/);
  await page
    .getByRole('button', { name: /^Apply/ })
    .first()
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Apply/ })
    .click();
  await expect(page.getByText(/Applied 1 change/)).toBeVisible();

  await page.getByRole('link', { name: 'Release' }).click();
  const out = page.getByTestId('candidates');
  await expect(out).toContainText(unrated.title);
  await out.getByRole('button', { name: 'Start release' }).click();
  const step = (id) => page.locator(`[data-step=${id}]`);
  for (const id of ['mc', 'mp', 'rc', 'rp']) {
    await step(id).getByTestId('step-button').click({ timeout: 20_000 });
  }
  await expect(page.getByText('Release finished')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Earlier releases')).toBeVisible();

  // The released film now has its frames, and the ratings change is no longer pending.
  await page.goto(`${base}#/new?frames=${unrated.id}`);
  await expect(page.locator('.published summary')).toContainText('2 frames already published');
  expect(api).toEqual([]);
});

test('the release shows the git commands it would run, and Reset starts over', async ({ page }) => {
  const api = await open(page);
  // Re-rate a rated film, then release it.
  const film = snapshot.catalog.find((f) => ratedIds.has(f.id) && /^[A-Za-z ]+$/.test(f.title));
  await page.goto(`${base}#/new`);
  await page.getByLabel('Film title').fill(film.title);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.locator('.pcard').filter({ hasText: film.title }).first().click();
  await page.getByRole('button', { name: 'Re-rate' }).click();
  await page.keyboard.type('0000000000');
  await page.getByTestId('flow-next').click(); // to Frames
  await page.getByTestId('flow-next').click(); // to Save
  await page.getByTestId('flow-next').click(); // Save draft
  await expect(page).toHaveURL(/#\/drafts/);
  await page
    .getByRole('button', { name: /^Apply/ })
    .first()
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Apply/ })
    .click();
  await page.getByRole('link', { name: 'Release' }).click();
  await page.getByTestId('candidates').getByRole('button', { name: 'Start release' }).click();
  const rc = page.locator('[data-step=rc]');
  await rc.getByTestId('step-button').click({ timeout: 20_000 });
  await expect(rc).toContainText('Demo: the desk would run git add -- ');
  await expect(rc).toContainText('git commit --only -m "Update ratings"');

  await page.getByRole('button', { name: 'Reset demo' }).click();
  await page.getByRole('button', { name: 'Start over' }).click();
  await expect(page.getByText('Drafts waiting')).toBeVisible();
  await expect(page.locator('.stat').first()).toContainText('0');
  await page.goto(`${base}#/release`);
  await expect(page.getByText('Nothing to release')).toBeVisible();
  expect(api).toEqual([]);
});
