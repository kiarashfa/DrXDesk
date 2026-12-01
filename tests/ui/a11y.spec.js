// Accessibility: axe (WCAG 2 A and AA rules) on every screen, in light and dark theme,
// including the health panel, the frame sheet with its preview and compare dialogs,
// and a phone-width pass. Serious or critical findings fail the test. The frame
// sheet runs against the real server on a fixture frame host; the other answers
// come from the test.

import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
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

let tmp, desk, cookie;
const image = (seed, w = 960, h = 400) =>
  sharp(
    Buffer.from(
      `<svg width="${w}" height="${h}"><rect width="100%" height="100%" fill="rgb(${(seed * 70) % 255},${(seed * 40 + 60) % 255},120)"/><circle cx="${80 + seed * 60}" cy="${h / 2}" r="${Math.round(h / 4)}" fill="#fff"/></svg>`,
    ),
  )
    .png()
    .toBuffer();

test.beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), 'drxdesk-a11y-'));
  const media = path.join(tmp, 'media');
  mkdirSync(media, { recursive: true });
  const srcs = [];
  for (const seed of [1, 2]) {
    const buf = await image(seed);
    const p = path.join(tmp, `p${seed}.png`);
    await fsp.writeFile(p, buf);
    srcs.push({ file: p, src: `p/${seed}`, key: sourceKey(sha1(buf)), srcSha1: sha1(buf) });
  }
  await encodeSources({ encodedDir: path.join(media, 'encoded'), sources: srcs });
  await publishFrames({
    mediaDir: media,
    encodedDir: path.join(media, 'encoded'),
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
  });
  const set = await new Promise((resolve) =>
    http.get(desk.launchUrl(), (res) => (res.resume(), resolve(res.headers['set-cookie'][0]))),
  );
  const [name, value] = set.split(';')[0].split('=');
  cookie = { name, value, url: desk.url };
  // Two dropped frames for film 77: one a copy of a published frame (a warning).
  const post = (n, buf) =>
    fetch(`${desk.url}api/uploads/77`, {
      method: 'POST',
      headers: {
        cookie: `${name}=${value}`,
        origin: desk.url.replace(/\/$/, ''),
        'x-file-name': n,
        'sec-fetch-site': 'same-origin',
      },
      body: buf,
    });
  await post('copy.png', await image(1));
  await post('new.png', await image(5));
});
test.afterAll(async () => {
  await desk.close();
  rmSync(tmp, { recursive: true, force: true });
});

const SCORES = [4, 4, 5, 3, 4, 5, 4, 4, 5, 4];
const FILM = {
  film: {
    tmdbId: 77,
    title: 'Published Film',
    year: 2001,
    poster: null,
    runtime: 120,
    genres: ['Drama'],
    directors: [{ id: 1, name: 'Some Director' }],
    cast: ['A', 'B'],
    omdb: { status: 'cached', ratings: { imdb: 7.2, rottenTomatoes: 90, metacritic: 80 } },
    tmdbRating: { score: 7, votes: 300 },
    slug: 'published-film-2001-77',
  },
  rated: {
    line: 5,
    ids: [77],
    title: 'Published Film',
    year: 2001,
    scores: SCORES,
    overall: 8.2,
    frames: 2,
  },
  frames: 2,
  sameDirector: [],
};
const DRAFTS = [
  {
    id: 'aaaaaaaaaaaa',
    kind: 'add',
    status: 'ready',
    tmdbId: 549509,
    title: 'The Brutalist',
    year: 2024,
    scores: SCORES,
    tag: 'TheBrutalist',
    film: { poster: null, directors: ['Brady Corbet'], slug: 'the-brutalist-2024-549509' },
    base: { hash: null, line: null, row: null },
    createdAt: 1,
    updatedAt: 2,
  },
  {
    id: 'bbbbbbbbbbbb',
    kind: 'rerate',
    status: 'draft',
    tmdbId: 77,
    title: 'Published Film',
    year: 2001,
    scores: [...SCORES.slice(0, 9), null],
    tag: 'PublishedFilm',
    film: { poster: null, directors: [], slug: null },
    base: { hash: 'x', line: 5, row: { tmdbId: 77, scores: SCORES } },
    createdAt: 1,
    updatedAt: 3,
  },
];

async function mock(page) {
  await page.context().addCookies([cookie]);
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/api/health')
      return json({
        version: 't',
        gitWrite: false,
        problems: [],
        repos: [
          {
            name: 'DrXRates',
            ok: true,
            branch: 'main',
            upstream: 'origin/main',
            ahead: 0,
            behind: 0,
            changes: 1,
          },
          {
            name: 'DrXMedia',
            ok: true,
            branch: 'main',
            upstream: 'origin/main',
            ahead: 0,
            behind: 0,
            changes: 0,
          },
        ],
        keys: { tmdb: true, omdb: true },
        checks: { tmdb: { ok: true, message: 'TMDB answers with this key', at: 1 }, omdb: null },
        job: null,
        omdb: {
          coverage: { have: 10, withImdbId: 12, ratedWithOmdb: 5, rated: 5, limitHit: false },
          cache: { present: true, files: 10, bytes: 2e6 },
        },
        disk: [{ name: 'DrXDesk', free: 50e9, total: 900e9, low: false }],
        meter: {
          stills: 8e8,
          waiting: 1e6,
          share: 0.75,
          warn: false,
          pack: 8e8,
          packShare: 0.75,
          packWarn: false,
          limit: 1024 ** 3,
          warnAt: 0.85,
        },
        backups: { last: { at: 1, drafts: ['x'], undone: false, backup: 'b.json' }, count: 1 },
        release: null,
        lastRelease: { id: 'r', status: 'done', closedAt: 1 },
      });
    if (p === '/api/overview')
      return json({
        rated: 1310,
        frames: 9767,
        drafts: { draft: 1, ready: 1, applied: 0 },
        resume: DRAFTS[1],
        todo: [{ id: 13, title: 'A Film', year: 2010, line: 3, poster: null }],
        lastApply: null,
      });
    if (p === '/api/ratings')
      return json({
        hash: 'x',
        list: [
          {
            line: 5,
            ids: [77],
            title: 'Published Film',
            year: 2001,
            scores: SCORES,
            overall: 8.2,
            skip: false,
          },
        ],
      });
    if (p === '/api/search')
      return json({
        page: 1,
        totalPages: 1,
        totalResults: 1,
        results: [
          {
            id: 77,
            title: 'Published Film',
            year: 2001,
            poster: null,
            votes: 300,
            rated: { line: 5, overall: 8.2 },
            frames: 2,
          },
        ],
      });
    if (p === '/api/films/77') return json(FILM);
    if (p === '/api/drafts' && route.request().method() === 'GET') return json({ drafts: DRAFTS });
    if (p === '/api/backups') return json({ last: null, files: [] });
    if (p === '/api/release')
      return json({
        gitWrite: false,
        overridePhrase: 'push anyway',
        steps: [],
        running: null,
        release: null,
        next: null,
        candidates: {
          ratings: [{ kind: 'add', line: 1311, title: 'The Brutalist', year: 2024, ids: [549509] }],
          frames: [
            {
              id: 77,
              title: 'Published Film',
              year: 2001,
              files: 2,
              bytes: 1,
              rated: true,
              encode: { full: 0, thumb: 0, total: 2 },
            },
          ],
          unapplied: [
            {
              id: 'bbbbbbbbbbbb',
              kind: 'rerate',
              status: 'draft',
              title: 'Published Film',
              year: 2001,
              tmdbId: 77,
            },
          ],
        },
        history: [
          {
            id: 'r',
            status: 'done',
            createdAt: 1,
            closedAt: 2,
            frames: 1,
            ratings: 1,
            run: { url: 'https://github.com/o/r/actions/runs/1' },
          },
        ],
      });
    return route.continue(); // frames, uploads and previews: the real server
  });
}

/** Run axe; collect serious and critical findings (all screens report, then one assert). */
async function audit(page, label, found) {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  for (const v of r.violations.filter((x) => ['serious', 'critical'].includes(x.impact))) {
    found.push(
      `${label}: ${v.id} (${v.impact}) ${v.help}: ${v.nodes
        .slice(0, 4)
        .map((n) => n.target.join(' '))
        .join(' | ')}${v.nodes[0]?.any?.[0]?.message ? ` [${v.nodes[0].any[0].message}]` : ''}`,
    );
  }
}

for (const theme of ['light', 'dark', 'matrix']) {
  test(`every screen passes axe in the ${theme} theme`, async ({ page }) => {
    const found = [];
    await page.addInitScript((t) => localStorage.setItem('drxdesk.theme', t), theme);
    await mock(page);

    await page.goto(`${desk.url}#/`);
    await expect(page.getByText('Continue where you left off')).toBeVisible();
    await audit(page, 'home', found);

    await page.getByRole('button', { name: /health/i }).click();
    await expect(page.locator('#health-panel')).toContainText('OMDb cache');
    await audit(page, 'health panel', found);
    await page.keyboard.press('Escape');

    await page.goto(`${desk.url}#/new`);
    await page.getByLabel('Film title').fill('published');
    await page.getByRole('button', { name: 'Search' }).click();
    await page.getByRole('button', { name: /Published Film/ }).click();
    await expect(page.getByText('Already rated')).toBeVisible();
    await audit(page, 'new film: find', found);
    await page.getByRole('button', { name: 'Re-rate' }).click();
    await expect(page.getByText('Dashed outline')).toBeVisible();
    await audit(page, 'new film: score', found);

    await page.getByTestId('flow-next').click();
    await expect(page.getByTestId('group').first()).toBeVisible();
    await audit(page, 'frame sheet', found);
    await page.getByTestId('group').first().locator('.tile .pick').first().click();
    await expect(page.getByRole('dialog', { name: 'Frame preview' })).toBeVisible();
    await audit(page, 'frame preview', found);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Compare' }).click();
    await expect(page.getByRole('dialog', { name: 'Compare frames' })).toBeVisible();
    await audit(page, 'compare', found);
    await page.keyboard.press('Escape');

    await page.getByTestId('flow-next').click();
    await expect(page.getByText('Replies (P.S.)')).toBeVisible();
    await audit(page, 'new film: save', found);

    await page.goto(`${desk.url}#/drafts`);
    await expect(page.getByText('The Brutalist').first()).toBeVisible();
    await audit(page, 'drafts: cards', found);
    await page.getByRole('button', { name: 'List' }).click();
    await audit(page, 'drafts: list', found);

    await page.goto(`${desk.url}#/release`);
    await expect(page.getByTestId('unapplied')).toBeVisible();
    await audit(page, 'release', found);
    expect(found, found.join(String.fromCharCode(10))).toEqual([]);
  });
}

test('the main screens pass axe at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const found = [];
  await mock(page);
  for (const [hash, ready] of [
    ['#/', 'Continue where you left off'],
    ['#/drafts', 'The Brutalist'],
    ['#/release', 'Going out'],
  ]) {
    await page.goto(`${desk.url}${hash}`);
    await expect(page.getByText(ready).first()).toBeVisible();
    await audit(page, `phone ${hash}`, found);
    // Nothing may stick out sideways; name what does.
    const out = await page.evaluate(() =>
      [...document.querySelectorAll('body *')]
        .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
        .filter((el) => getComputedStyle(el).position !== 'fixed')
        .slice(0, 5)
        .map(
          (el) =>
            `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} ${Math.round(el.getBoundingClientRect().right)}px`,
        ),
    );
    expect(out, `${hash} scrolls sideways`).toEqual([]);
  }
  expect(found, found.join(String.fromCharCode(10))).toEqual([]);
});

test('dialogs take the focus and give it back; Escape closes them', async ({ page }) => {
  await mock(page);
  await page.goto(`${desk.url}#/new?frames=77`);
  const tile = page.getByTestId('group').first().locator('.tile .pick').first();
  await tile.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Frame preview' });
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(tile).toBeFocused();
});
