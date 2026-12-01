// The frame sheet in the built UI against the real server (uploads, groups, encode job)
// on a fixture frame host; only the film lookup and the health report are answered by
// the test. Covers: choose files, drop files onto a group, the lead, scene titles,
// dragging a frame between groups, the full group refusal, near-duplicate compare,
// published frames greyed with numbering after them, encode with progress, and the
// P.S. replies on the Save step.

import { test, expect } from '@playwright/test';
import http from 'node:http';
import { mkdirSync, mkdtempSync, promises as fsp, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { startServer } from '../../src/server/start.js';
import { createKeys } from '../../src/core/keys.js';
import { encodeSources } from '../../src/pipeline/encode.js';
import { publishFrames } from '../../src/pipeline/publish.js';
import { sha1, sourceKey } from '../../src/pipeline/settings.js';

let tmp, media, desk, cookie;

async function image(seed, { width = 960, height = 400 } = {}) {
  const svg = `<svg width="${width}" height="${height}"><rect width="100%" height="100%" fill="rgb(${(seed * 70) % 255},${(seed * 40 + 60) % 255},120)"/><circle cx="${80 + seed * 60}" cy="${height / 2}" r="${Math.round(height / 4)}" fill="#fff"/><rect x="${(seed * 97) % width}" y="10" width="60" height="${height - 20}" fill="#111"/></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
const file = async (name, seed, size) => ({
  name,
  mimeType: 'image/png',
  buffer: await image(seed, size),
});

test.beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), 'drxdesk-ui-frames-'));
  media = path.join(tmp, 'media');
  mkdirSync(media, { recursive: true });
  // Film 77 has two published frames.
  const enc = path.join(media, 'encoded');
  const srcs = [];
  for (const seed of [1, 2]) {
    const buf = await image(seed);
    const p = path.join(tmp, `pub${seed}.png`);
    await fsp.writeFile(p, buf);
    srcs.push({ file: p, src: `p/${seed}`, key: sourceKey(sha1(buf)), srcSha1: sha1(buf) });
  }
  await encodeSources({ encodedDir: enc, sources: srcs });
  await publishFrames({
    mediaDir: media,
    encodedDir: enc,
    films: [
      {
        id: 77,
        sources: srcs.map((s, i) => ({ file: `p${i}`, srcSha1: s.srcSha1, slot: i, title: null })),
      },
    ],
  });
  desk = await startServer({
    config: { dataDir: path.join(tmp, 'desk'), ratesRepo: tmp, mediaRepo: media, port: 0 },
    keys: createKeys({}),
    port: 0,
    health: async () => ({ ok: true, repos: [], problems: [], keys: {} }),
  });
  // Sign in once; each test's browser gets the cookie.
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

const LOOKUP = (id, title, year, rated) => ({
  film: {
    tmdbId: id,
    title,
    year,
    poster: null,
    runtime: 120,
    genres: [],
    directors: [{ id: 1, name: 'Some Director' }],
    cast: [],
    omdb: { status: 'cached', ratings: null },
    tmdbRating: null,
    slug: `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${year}-${id}`,
  },
  rated,
  frames: 0,
  sameDirector: [],
});

async function open(page, id) {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const json = (body) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/api/health')
      return json({ version: 't', gitWrite: false, problems: [], repos: [], keys: {}, job: null });
    if (url.pathname === '/api/ratings') return json({ hash: 'x', list: [] });
    if (url.pathname === '/api/overview') return route.fulfill({ status: 404, body: '{}' });
    if (url.pathname === '/api/films/77')
      return json(
        LOOKUP(77, 'Published Film', 2001, {
          line: 5,
          ids: [77],
          title: 'Published Film',
          year: 2001,
          scores: [4, 4, 4, 4, 4, 4, 4, 4, 4, 4],
          overall: 8,
          frames: 2,
        }),
      );
    if (url.pathname === '/api/films/549509')
      return json(
        LOOKUP(549509, 'The Brutalist', 2024, {
          line: 9,
          ids: [549509],
          title: 'The Brutalist',
          year: 2024,
          scores: [5, 5, 5, 4, 4, 5, 5, 5, 4, 4],
          overall: 9,
          frames: 0,
        }),
      );
    return route.continue();
  });
  await page.context().addCookies([cookie]);
  await page.goto(`${desk.url}#/new?frames=${id}`);
  await expect(page.getByRole('heading', { name: 'Add frames' })).toBeVisible();
}

/** Drop files from "the computer" onto an element. */
async function dropFiles(page, selector, files) {
  const dt = await page.evaluateHandle(
    (list) => {
      const dt = new DataTransfer();
      for (const f of list) {
        const bin = atob(f.b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        dt.items.add(new File([bytes], f.name, { type: 'image/png' }));
      }
      return dt;
    },
    files.map((f) => ({ name: f.name, b64: f.buffer.toString('base64') })),
  );
  await page.locator(selector).dispatchEvent('drop', { dataTransfer: dt });
}

test('a film without frames: files, lead, groups, titles, encode, replies', async ({ page }) => {
  await open(page, 549509);
  const groups = page.getByTestId('group');
  await page
    .getByTestId('file-input')
    .setInputFiles([
      await file('a.png', 11),
      await file('b.png', 12),
      await file('c.png', 3),
      await file('d.png', 4),
      await file('e.png', 5),
    ]);
  await expect(groups).toHaveCount(2);
  await expect(groups.nth(0).locator('.tile')).toHaveCount(4);
  await expect(groups.nth(1).locator('.tile')).toHaveCount(1);
  await expect(page.locator('.lead-slot')).toBeVisible();

  // Star the last frame: it becomes the lead (frame 001), the others follow.
  await groups.nth(1).locator('.tile').first().getByRole('button', { name: 'Make lead' }).click();
  await expect(page.locator('.lead-block .chip')).toHaveText('Lead · 001');
  await expect(groups).toHaveCount(1);
  await expect(groups.nth(0).locator('.n')).toHaveText(['002', '003', '004', '005']);

  // Files dropped onto the full group overflow into a new group.
  await dropFiles(page, '[data-testid=group] >> nth=0', [await file('f.png', 6)]);
  await expect(groups).toHaveCount(2);
  await expect(groups.nth(1).locator('.n')).toHaveText(['006']);

  // Drag a frame from the first group into the second.
  await groups.nth(0).locator('.tile').nth(3).dragTo(groups.nth(1).locator('.slot').first());
  await expect(groups.nth(0).locator('.tile')).toHaveCount(3);
  await expect(groups.nth(1).locator('.tile')).toHaveCount(2);

  // A full group refuses a dragged frame.
  await dropFiles(page, '[data-testid=group] >> nth=1', [
    await file('g.png', 7),
    await file('h.png', 8),
  ]);
  await expect(groups.nth(1).locator('.tile')).toHaveCount(4);
  await groups.nth(0).locator('.tile').first().dragTo(groups.nth(1).locator('.tile').first());
  await expect(page.getByText('A group holds 4 frames. Drag one out first.')).toBeVisible();
  await expect(groups.nth(1).locator('.tile')).toHaveCount(4);

  // Scene title, saved on change.
  await groups.nth(1).getByLabel('Scene title of group 2').fill('The quarry #DrX_Test');
  await groups.nth(1).getByLabel('Scene title of group 2').press('Tab');
  await expect(groups.nth(1).getByLabel('Scene title of group 2')).toHaveValue('The quarry');

  // Encode with progress, then all encoded.
  await page.getByRole('button', { name: 'Encode now' }).click();
  await expect(page.getByText('All 8 frames encoded and ready')).toBeVisible({ timeout: 60_000 });

  // Full-size preview with arrow keys.
  await page.locator('.lead-img').click();
  await expect(page.getByRole('dialog', { name: 'Frame preview' })).toContainText('001 · lead');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog', { name: 'Frame preview' })).toContainText('002 · group 1');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByTestId('flow-next').click();
  await expect(page.getByTestId('frames-summary')).toHaveText('8 new frames.');
  await expect(page.getByTestId('replies').locator('pre')).toHaveText(['P.S.', 'P.S. The quarry']);
  await expect(page.getByTestId('replies').locator('.q4').nth(1).locator('img')).toHaveCount(4);
});

test('a film with published frames: greyed strip, numbering after, near duplicate', async ({
  page,
}) => {
  await open(page, 77);
  await expect(page.locator('.published summary')).toContainText(
    '2 frames already published (001 to 002). New frames continue from 003',
  );
  await expect(page.locator('.pub')).toHaveCount(2);
  await expect(page.locator('.lead-block')).toHaveCount(0);

  // A JPEG letterboxed copy of published frame 1 and a new frame.
  const copy = await sharp(await image(1))
    .extend({ top: 60, bottom: 60, background: '#000' })
    .jpeg({ quality: 80 })
    .toBuffer();
  await page
    .getByTestId('file-input')
    .setInputFiles([
      { name: 'copy.jpg', mimeType: 'image/jpeg', buffer: copy },
      await file('new.png', 9),
    ]);
  const tiles = page.getByTestId('group').first().locator('.tile');
  await expect(tiles).toHaveCount(2);
  await expect(tiles.locator('.n')).toHaveText(['003', '004']);
  await expect(tiles.first().locator('.w')).toHaveText('Looks like published 001');
  await expect(tiles.first().getByRole('button', { name: 'Make lead' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Compare' }).click();
  const cmp = page.getByRole('dialog', { name: 'Compare frames' });
  await expect(cmp.locator('figcaption')).toHaveText(['003 · copy.jpg', 'Published 001']);
  await cmp.getByRole('button', { name: 'Remove 003' }).click();
  await expect(tiles).toHaveCount(1);
  await expect(tiles.locator('.n')).toHaveText(['003']);
  await expect(page.getByRole('button', { name: 'Compare' })).toHaveCount(0);
});
