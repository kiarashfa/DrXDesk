// Keyboard-first scoring in the built UI: digit entry, refusal of 6 to 9, Backspace,
// paste of ten digits, live totals equal to the site's computeTotals, the post text,
// autosave, and the re-rate markers. The real server serves the page; API answers come
// from the test.

import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer } from '../../src/server/start.js';
import { createKeys } from '../../src/core/keys.js';
import { DEFAULTS, DESK_ROOT } from '../../src/core/config.js';

const ratesRepo = path.resolve(DESK_ROOT, DEFAULTS.ratesRepo);
const meta = await import(pathToFileURL(path.join(ratesRepo, 'shared', 'rating-meta.mjs')).href);
const { scoresToObject } = await import(
  pathToFileURL(path.join(ratesRepo, 'shared', 'ratings.mjs')).href
);
const expected = (s) => meta.computeTotals(scoresToObject(s));

let tmp, desk;
test.beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), 'drxdesk-ui-'));
  desk = await startServer({
    config: { dataDir: tmp, ratesRepo: tmp, mediaRepo: tmp, port: 0 },
    keys: createKeys({}),
    port: 0,
    health: async () => ({ ok: true }),
  });
});
test.afterAll(async () => {
  await desk.close();
  rmSync(tmp, { recursive: true, force: true });
});

const LOOKUP = (id, title, year, rated = null) => ({
  film: {
    tmdbId: id,
    title,
    year,
    poster: null,
    runtime: 120,
    genres: ['Drama'],
    directors: [{ id: 1, name: 'Some Director' }],
    cast: ['A', 'B'],
    omdb: { status: 'cached', ratings: { imdb: 7.2, rottenTomatoes: 93, metacritic: 91 } },
    tmdbRating: { score: 7, votes: 3104 },
    slug: `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${year}-${id}`,
  },
  rated,
  frames: 0,
  sameDirector: [],
});

async function mockApi(page, posts) {
  let n = 0;
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const json = (body, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/api/health')
      return json({
        version: 'test',
        gitWrite: false,
        problems: [],
        repos: [],
        keys: { tmdb: true, omdb: true },
        job: null,
      });
    if (p === '/api/ratings')
      return json({
        hash: 'x',
        list: [
          {
            line: 2,
            ids: [10],
            title: 'Close One',
            year: 2000,
            scores: [4, 4, 4, 4, 2, 4, 4, 5, 5, 4],
            overall: 8,
            skip: false,
          },
        ],
      });
    if (p === '/api/search') {
      return json({
        page: 1,
        totalPages: 1,
        totalResults: 2,
        results: [
          {
            id: 549509,
            title: 'The Brutalist',
            year: 2024,
            poster: null,
            votes: 3104,
            rated: null,
            frames: 0,
          },
          {
            id: 974576,
            title: 'Conclave',
            year: 2024,
            poster: null,
            votes: 2950,
            rated: { line: 1256, overall: 6.2 },
            frames: 14,
          },
        ],
      });
    }
    if (p === '/api/films/549509') return json(LOOKUP(549509, 'The Brutalist', 2024));
    if (p === '/api/films/974576') {
      return json(
        LOOKUP(974576, 'Conclave', 2024, {
          line: 1256,
          title: 'Conclave',
          year: 2024,
          ids: [974576],
          scores: [2, 2, 4, 4, 2, 3, 4, 3, 3, 4],
          overall: 6.2,
          frames: 14,
        }),
      );
    }
    if (p === '/api/drafts' && req.method() === 'POST') {
      const body = req.postDataJSON();
      posts.push(body);
      return json({ id: `a${String(++n).padStart(11, '0')}`, status: 'draft', ...body }, 201);
    }
    if (p.startsWith('/api/drafts/') && req.method() === 'POST') {
      const body = req.postDataJSON();
      posts.push(body);
      return json({ id: p.split('/')[3], kind: 'add', title: 'x', year: 2024, ...body });
    }
    return json({ error: 'not mocked' }, 404);
  });
}

async function openScoring(page, title = 'brut', pick = 'The Brutalist') {
  await page.goto(`${desk.url}#/new`);
  await page.getByLabel('Film title').fill(title);
  await page.getByRole('button', { name: 'Search' }).click();
  await page
    .getByRole('button', { name: new RegExp(pick) })
    .first()
    .click();
  await expect(page.getByText('/movie/')).toBeVisible();
}

const values = (page) =>
  page.$$eval('[data-score]', (els) =>
    els.map((e) => e.getAttribute('aria-label').split(': ').pop()),
  );

test('typing ten digits fills every part, totals match computeTotals, the post text follows', async ({
  page,
}) => {
  const posts = [];
  await mockApi(page, posts);
  await openScoring(page);
  await page.getByTestId('flow-next').click();
  await expect(page.locator('#score-0')).toBeFocused();
  for (const d of '4444244555') await page.keyboard.press(d);
  const s = [4, 4, 4, 4, 2, 4, 4, 5, 5, 5];
  expect(await values(page)).toEqual(s.map(String));
  const t = expected(s);
  await expect(page.getByTestId('total-content')).toHaveText(meta.fmtScore(t.contentAvg));
  await expect(page.getByTestId('total-form')).toHaveText(meta.fmtScore(t.formAvg));
  await expect(page.getByTestId('total-overall')).toHaveText(meta.fmtScore(t.overall));
  const text = await page.getByTestId('post-text').innerText();
  expect(text).toContain('#TheBrutalist [2024]');
  expect(text).toContain('C: 4 | 4 | 4 | 4 | 2 ~ 3.6');
  expect(text).toContain('F: 4 | 4 | 5 | 5 | 5 ~ 4.6');
  expect(text).toContain('R: 8.2/10');
  expect(text).toContain('#DrX_TheBrutalist');
  await expect(page.getByTestId('flow-next')).toBeEnabled();
  await expect.poll(() => posts.length).toBeGreaterThan(0);
  expect(posts.at(-1).scores).toEqual(s);
});

test('6 to 9 and letters are refused; Backspace clears, then steps back', async ({ page }) => {
  await mockApi(page, []);
  await openScoring(page);
  await page.getByTestId('flow-next').click();
  await page.keyboard.press('7');
  await page.keyboard.press('x');
  expect((await values(page))[0]).toBe('empty');
  await expect(page.locator('#score-0')).toBeFocused();
  for (const d of '3210') await page.keyboard.press(d);
  await expect(page.locator('#score-4')).toBeFocused();
  await page.keyboard.press('Backspace');
  expect((await values(page)).slice(0, 4)).toEqual(['3', '2', '1', 'empty']);
  await expect(page.locator('#score-3')).toBeFocused();
  await page.keyboard.press('Backspace');
  expect((await values(page)).slice(0, 4)).toEqual(['3', '2', 'empty', 'empty']);
  await expect(page.locator('#score-2')).toBeFocused();
  await expect(page.getByTestId('total-overall')).toHaveText('–');
  await expect(page.getByTestId('flow-next')).toBeDisabled();
  await page.keyboard.press('End');
  await expect(page.locator('#score-9')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(page.locator('#score-0')).toBeFocused();
});

test('pasting ten digits (even a whole post line) fills all parts', async ({ page }) => {
  await mockApi(page, []);
  await openScoring(page);
  await page.getByTestId('flow-next').click();
  const paste = (text) =>
    page.locator('#score-0').evaluate((el, t) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', t);
      el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
      );
    }, text);
  await paste('4 4 4 4 2 | 4 4 5 5 5');
  expect(await values(page)).toEqual(['4', '4', '4', '4', '2', '4', '4', '5', '5', '5']);
  await paste('C: 1 | 2 | 3 | 4 | 5 ~ 3\nF: 5 | 4 | 3 | 2 | 1 ~ 3');
  expect(await values(page)).toEqual(['1', '2', '3', '4', '5', '5', '4', '3', '2', '1']);
  const t = expected([1, 2, 3, 4, 5, 5, 4, 3, 2, 1]);
  await expect(page.getByTestId('total-overall')).toHaveText(meta.fmtScore(t.overall));
  // A whole post as it appears on X: title with year, both halves, the total, the tag.
  await paste(
    '#ThePrisonerOfAzkaban [2004]\nC: 4 | 4 | 4 | 4 | 2 ~ 3.6\nF: 4 | 4 | 5 | 5 | 5 ~ 4.6\nR: 8.2/10\n\n#DrX_ThePrisonerOfAzkaban',
  );
  expect(await values(page)).toEqual(['4', '4', '4', '4', '2', '4', '4', '5', '5', '5']);
  await expect(page.getByTestId('total-overall')).toHaveText('8.2');
});

test('clicking a number works like typing it', async ({ page }) => {
  await mockApi(page, []);
  await openScoring(page);
  await page.getByTestId('flow-next').click();
  await page
    .getByRole('group', { name: 'Uniqueness & originality' })
    .getByRole('button', { name: '3' })
    .click();
  expect((await values(page))[0]).toBe('3');
  await expect(page.locator('#score-1')).toBeFocused();
});

test('a rated film cannot be added again; re-rate starts from the old scores and marks changes', async ({
  page,
}) => {
  const posts = [];
  await mockApi(page, posts);
  await openScoring(page, 'conclave', 'Conclave');
  await expect(page.getByText('Adding it again is blocked')).toBeVisible();
  await expect(page.getByTestId('flow-next')).toBeDisabled();
  await page.getByRole('button', { name: 'Re-rate' }).click();
  expect(await values(page)).toEqual(['2', '2', '4', '4', '2', '3', '4', '3', '3', '4']);
  await page.keyboard.press('4');
  const was = page.getByRole('group', { name: 'Uniqueness & originality' }).locator('button.was');
  await expect(was).toHaveText('2');
  await expect.poll(() => posts.length).toBeGreaterThan(0);
  expect(posts[0]).toMatchObject({ kind: 'rerate', of: 974576 });
});
