// The release and health routes over HTTP, with a fake git (writes off, as in a
// rehearsal) and fake answers from TMDB and OMDb: candidates, start, the release-run
// action and its argument checks, commit messages, override and abandon, the health
// report, and key checks that never echo a key.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULTS, DESK_ROOT } from '../../src/core/config.js';
import { createKeys } from '../../src/core/keys.js';
import { startServer } from '../../src/server/start.js';
import { createFakeGit } from '../../src/core/fake-git.js';

const realRates = path.resolve(DESK_ROOT, DEFAULTS.ratesRepo);
const present = existsSync(path.join(realRates, 'shared', 'ratings.mjs'));
const TMDB = 'tmdb-token-for-tests-123456';
const OMDB = 'omdb-key-for-tests-654321';

let tmp, desk, port, cookie, fake;
const fetched = [];

function request(method, p, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: p,
        headers: {
          cookie,
          ...(method === 'POST'
            ? { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }
            : {}),
        },
      },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () =>
          resolve({ status: res.statusCode, json: JSON.parse(text || '{}'), text }),
        );
      },
    );
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
const get = (p) => request('GET', p);
const post = (p, b = {}) => request('POST', p, b);
async function runStep(step) {
  const r = await post('/api/actions/release-run', { args: step ? { step } : {} });
  if (r.status !== 202) return r;
  for (let i = 0; i < 400; i++) {
    const j = await get(`/api/jobs/${r.json.job.id}`);
    if (j.json.job.state !== 'running') return j;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error('job did not finish');
}

beforeAll(async () => {
  if (!present) return;
  tmp = mkdtempSync(path.join(tmpdir(), 'drxdesk-relapi-'));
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
  writeFileSync(path.join(rates, 'scripts', 'build-data.mjs'), "console.log('built');\n");
  writeFileSync(path.join(rates, 'data', 'cache', 'omdb', 'a.json'), '{"x":1}');
  writeFileSync(path.join(rates, 'data', 'cache', 'omdb', 'b.json'), '{"y":2}');
  const lib = await import(pathToFileURL(path.join(realRates, 'shared', 'ratings.mjs')).href);
  const row = { title: 'Five', year: 1999, tmdbId: 5, scores: [4, 4, 4, 4, 4, 4, 4, 4, 4, 4] };
  writeFileSync(path.join(rates, 'data', 'ratings.json'), lib.serializeRatings([row]));
  writeFileSync(
    path.join(rates, 'data', 'generated', 'movies.json'),
    JSON.stringify([
      { id: 5, title: 'Five', year: 1999, slug: 'five-1999-5', myRating: {}, omdb: {} },
      { id: 900, title: 'New One', year: 2024, slug: 'new-one-2024-900', myRating: {}, omdb: {} },
    ]),
  );
  writeFileSync(
    path.join(rates, 'data', 'generated', 'meta.json'),
    JSON.stringify({
      generatedAt: '2026-12-01T00:00:00.000Z',
      counts: { movies: 2, rated: 2 },
      omdbCoverage: { have: 2, withImdbId: 2, ratedWithOmdb: 2, limitHit: false },
    }),
  );
  writeFileSync(path.join(media, 'stills.json'), JSON.stringify({ version: 1, films: {} }));
  fake = createFakeGit({
    [rates]: { ignore: ['data/cache/'], url: 'https://github.com/owner/rates.git' },
    [media]: { url: 'https://github.com/owner/media.git' },
  });
  // After the snapshot: an applied draft added a film.
  writeFileSync(
    path.join(rates, 'data', 'ratings.json'),
    lib.serializeRatings([
      row,
      { title: 'New One', year: 2024, tmdbId: 900, scores: [5, 5, 5, 5, 5, 4, 4, 4, 4, 4] },
    ]),
  );
  const fetchImpl = async (url, opts = {}) => {
    fetched.push({ url: String(url), headers: opts.headers ?? {} });
    if (String(url).startsWith('https://api.themoviedb.org/'))
      return Response.json({ images: {} }, { status: 200 });
    if (String(url).startsWith('https://www.omdbapi.com/'))
      return Response.json({ Response: 'False', Error: 'Request limit reached!' });
    throw new Error('unexpected fetch');
  };
  desk = await startServer({
    config: { dataDir: path.join(tmp, 'desk'), ratesRepo: rates, mediaRepo: media, port: 0 },
    keys: createKeys({ TMDB_TOKEN: TMDB, OMDB_API_KEY: OMDB }),
    port: 0,
    gitStub: { exec: fake.exec, env: {} },
    releaseOptions: { fetchImpl },
  });
  port = desk.port;
  const set = await new Promise((resolve) =>
    http.get(desk.launchUrl(), (res) => (res.resume(), resolve(res.headers['set-cookie'][0]))),
  );
  cookie = set.split(';')[0];
}, 60_000);

afterAll(async () => {
  if (!present) return;
  await desk.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe.skipIf(!present)('release routes', () => {
  it('lists what could go out and opens a release', async () => {
    const v = await get('/api/release');
    expect(v.status).toBe(200);
    expect(v.json).toMatchObject({ release: null, gitWrite: false, overridePhrase: 'push anyway' });
    expect(v.json.candidates.ratings.map((c) => [c.kind, c.title])).toEqual([['add', 'New One']]);
    expect(v.json.steps.map((s) => s.id)).toEqual([
      'pre',
      'pub',
      'mc',
      'mp',
      'live',
      'data',
      'churn',
      'build',
      'rc',
      'rp',
      'deploy',
    ]);
    expect((await post('/api/release/start', { frames: [123] })).status).toBe(409);
    expect((await post('/api/release/start', { frames: ['x'] })).status).toBe(400);
    const s = await post('/api/release/start', {});
    expect(s.status).toBe(200);
    expect(s.json.release.status).toBe('open');
    expect(s.json.next).toBe('pre');
    expect((await post('/api/release/start', {})).status).toBe(409);
  });

  it('runs steps as a job, checks the click, and stops at a button', async () => {
    expect((await runStep('nope')).status).toBe(400);
    expect((await post('/api/actions/release-run', { args: { x: 1 } })).status).toBe(400);
    const j = await runStep();
    expect(j.json.job.state).toBe('done');
    expect(j.json.job.result).toMatchObject({ ok: true, next: 'rc' });
    const v = await get('/api/release');
    const st = Object.fromEntries(
      Object.entries(v.json.release.steps).map(([k, x]) => [k, x.state]),
    );
    expect(st).toMatchObject({
      pre: 'done',
      pub: 'skip',
      data: 'done',
      churn: 'done',
      rc: 'ready',
    });
    expect(v.json.next).toBe('rc');
  });

  it('edits commit messages within limits; refuses a wrong override', async () => {
    expect(
      (await post('/api/release/messages', { rates: { title: 'x'.repeat(73), details: '' } }))
        .status,
    ).toBe(409);
    const m = await post('/api/release/messages', {
      rates: { title: 'Update ratings', details: '- Add: New One (2024)', on: false },
    });
    expect(m.status).toBe(200);
    expect(m.json.release.messages.rates).toEqual({
      title: 'Update ratings',
      details: '- Add: New One (2024)',
      on: false,
    });
    expect((await post('/api/release/override', { typed: 'nope' })).status).toBe(409);
  });

  it('rehearses the commit with writes off, then abandons', async () => {
    const j = await runStep('rc');
    expect(j.json.job.result.ok).toBe(true);
    const v = await get('/api/release');
    expect(v.json.release.steps.rc.state).toBe('rehearsed');
    expect(v.json.release.steps.rc.detail).toMatch(/Would run: git add -- data\/ratings\.json/);
    expect(fake.writes()).toEqual([]);
    const a = await post('/api/release/abandon');
    expect(a.json.release).toBeNull();
    expect(a.json.history[0]).toMatchObject({ status: 'abandoned', ratings: 1 });
  });
});

describe.skipIf(!present)('health', () => {
  it('reports repos, OMDb, disk, backups and the last release, never a key', async () => {
    const h = await get('/api/health');
    expect(h.status).toBe(200);
    expect(h.json.keys).toEqual({ tmdb: true, omdb: true });
    expect(h.json.omdb.cache).toMatchObject({ present: true, files: 2 });
    expect(h.json.omdb.coverage).toMatchObject({ have: 2, rated: 2, limitHit: false });
    expect(h.json.disk.length).toBeGreaterThan(0);
    expect(h.json.disk[0].free).toBeGreaterThan(0);
    expect(h.json.backups).toEqual({ last: null, count: 0 });
    expect(h.json.lastRelease).toMatchObject({ status: 'abandoned' });
    expect(h.json.repos.map((r) => [r.name, r.ok, r.branch])).toEqual([
      ['DrXRates', true, 'main'],
      ['DrXMedia', true, 'main'],
    ]);
    expect(h.text).not.toContain(TMDB);
    expect(h.text).not.toContain(OMDB);
  });

  it('checks keys against the services on request and never echoes them', async () => {
    const t = await post('/api/health/check', { service: 'tmdb' });
    expect(t.json).toMatchObject({ ok: true, message: 'TMDB answers with this key' });
    const call = fetched.find((f) => f.url.startsWith('https://api.themoviedb.org/'));
    expect(call.headers.Authorization).toBe(`Bearer ${TMDB}`);
    expect(call.url).not.toContain(TMDB);
    const o = await post('/api/health/check', { service: 'omdb' });
    expect(o.json).toMatchObject({ ok: false, message: 'OMDb daily limit reached' });
    expect(o.text).not.toContain(OMDB);
    expect((await post('/api/health/check', { service: 'x' })).status).toBe(400);
    const h = await get('/api/health');
    expect(h.json.checks.tmdb.ok).toBe(true);
    expect(h.text).not.toContain(TMDB);
  });
});
