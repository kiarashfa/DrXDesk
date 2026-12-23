// The ratings routes and the apply and undo actions over HTTP, on a fixture ratings
// repo (shared modules and ratings.json copied, a small generated catalog, a fake
// lookup tool) and a fake TMDB. Also the contract of the real ratings repo's desk tools,
// run offline and read-only.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULTS, DESK_ROOT } from '../../src/core/config.js';
import { createKeys } from '../../src/core/keys.js';
import { startServer } from '../../src/server/start.js';
import { createSearch, SearchError } from '../../src/core/tmdb-search.js';

const realRepo = path.resolve(DESK_ROOT, DEFAULTS.ratesRepo);
const present =
  existsSync(path.join(realRepo, 'shared', 'ratings.mjs')) &&
  existsSync(path.join(realRepo, 'data', 'ratings.json'));
// The film cache is too large for git, so only a computer that has built the ratings site has it.
const cached = existsSync(path.join(realRepo, 'data', 'cache', 'tmdb'));
const KEY = 'test-tmdb-token-abcdef123456';

let tmp, repo, desk, port, cookie, tmdbCalls;
const file = () => path.join(repo, 'data', 'ratings.json');

function request(method, p, body, extra = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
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
          ...extra,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // not JSON
          }
          resolve({ status: res.statusCode, json, text });
        });
      },
    );
    req.on('error', reject);
    req.end(data);
  });
}
const get = (p) => request('GET', p);
const post = (p, b = {}) => request('POST', p, b);

async function runJob(name, args) {
  const r = await post(`/api/actions/${name}`, { args });
  if (r.status !== 202) return r;
  const id = r.json.job.id;
  for (let i = 0; i < 200; i++) {
    const j = await get(`/api/jobs/${id}`);
    if (j.json.job.state !== 'running') return { status: 202, job: j.json.job };
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error('job did not finish');
}

beforeAll(async () => {
  if (!present) return;
  tmp = mkdtempSync(path.join(tmpdir(), 'drxdesk-ratings-'));
  repo = path.join(tmp, 'rates');
  mkdirSync(path.join(repo, 'data', 'generated'), { recursive: true });
  mkdirSync(path.join(repo, 'scripts', 'desk'), { recursive: true });
  cpSync(path.join(realRepo, 'shared'), path.join(repo, 'shared'), { recursive: true });
  cpSync(path.join(realRepo, 'data', 'ratings.json'), file());
  const movie = (id, title, year, directors, rated = true) => ({
    id,
    title,
    year,
    slug: `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${year}-${id}`,
    poster: `/p${id}.jpg`,
    directors: directors.map((name, i) => ({ id: i + 1, name })),
    myRating: rated ? {} : null,
  });
  writeFileSync(
    path.join(repo, 'data', 'generated', 'movies.json'),
    JSON.stringify([
      movie(603, 'The Matrix', 1999, ['Lana Wachowski', 'Lilly Wachowski']),
      movie(604, 'The Matrix Reloaded', 2003, ['Lana Wachowski']),
      movie(974576, 'Conclave', 2024, ['Edward Berger']),
      movie(673, 'Harry Potter and the Prisoner of Azkaban', 2004, ['Alfonso Cuarón']),
    ]),
  );
  const lookups = {
    603: { title: 'The Matrix', year: 1999, directors: ['Lana Wachowski', 'Lilly Wachowski'] },
    549509: { title: 'The Brutalist', year: 2024, directors: ['Brady Corbet'] },
    964318: { title: 'Kalak', year: 2024, directors: ['Isaac Niemand'] },
    1203466: { title: 'Another Kalak', year: 2023, directors: [] },
  };
  writeFileSync(
    path.join(repo, 'scripts', 'desk', 'lookup.mjs'),
    `const L = ${JSON.stringify(lookups)};
const id = Number(process.argv[process.argv.indexOf('--tmdb') + 1]);
const f = L[id];
if (!f) { console.log(JSON.stringify({ error: 'TMDB has no film with id ' + id })); process.exit(1); }
console.log(JSON.stringify({ tmdbId: id, title: f.title, year: f.year, poster: '/x.jpg', runtime: 100, genres: [], cast: [], directors: f.directors.map((name, i) => ({ id: i, name })), omdb: { status: 'cached', ratings: null }, tmdbRating: null, slug: f.title.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + f.year + '-' + id, network: { tmdb: 0, omdb: 0 } }));
`,
  );
  const media = path.join(tmp, 'media');
  mkdirSync(media);
  const frames = (n) => Array.from({ length: n }, (_, i) => [i + 1, 1920, 800, '000000', 0, -1]);
  writeFileSync(
    path.join(media, 'stills.json'),
    JSON.stringify({
      films: {
        603: { scenes: [], frames: frames(57) },
        974576: { scenes: [], frames: frames(14) },
      },
    }),
  );

  tmdbCalls = [];
  const fakeFetch = async (url, opts) => {
    tmdbCalls.push({ url: String(url), auth: opts.headers.Authorization });
    return new Response(
      JSON.stringify({
        page: 1,
        total_pages: 1,
        total_results: 2,
        results: [
          {
            id: 603,
            title: 'The Matrix',
            release_date: '1999-03-31',
            poster_path: '/m.jpg',
            vote_count: 28000,
          },
          {
            id: 549509,
            title: 'The Brutalist',
            original_title: 'The Brutalist',
            release_date: '2024-12-20',
            poster_path: null,
            vote_count: 3000,
          },
        ],
      }),
      { status: 200 },
    );
  };
  desk = await startServer({
    config: { dataDir: path.join(tmp, 'desk'), ratesRepo: repo, mediaRepo: media, port: 0 },
    keys: createKeys({ TMDB_TOKEN: KEY }),
    port: 0,
    health: async () => ({ ok: true }),
    fetchImpl: fakeFetch,
  });
  port = desk.port;
  const auth = await new Promise((resolve) =>
    http.get(desk.launchUrl(), (res) => (res.resume(), resolve(res.headers['set-cookie'][0]))),
  );
  cookie = auth.split(';')[0];
});

afterAll(async () => {
  if (!present) return;
  await desk.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe.skipIf(!present)('search and lookup', () => {
  it('marks rated films, sends the key only as a header, and caches answers in memory', async () => {
    const r = await get('/api/search?q=matrix&year=1999');
    expect(r.status).toBe(200);
    const matrix = r.json.results.find((m) => m.id === 603);
    expect(matrix).toMatchObject({
      title: 'The Matrix',
      year: 1999,
      rated: { line: expect.any(Number) },
      frames: 57,
    });
    expect(r.json.results.find((m) => m.id === 549509).rated).toBeNull();
    expect(tmdbCalls).toHaveLength(1);
    expect(tmdbCalls[0].auth).toBe(`Bearer ${KEY}`);
    expect(tmdbCalls[0].url).not.toContain(KEY);
    expect(tmdbCalls[0].url).toContain('query=matrix');
    expect(r.text).not.toContain(KEY);
    await get('/api/search?q=matrix&year=1999');
    expect(tmdbCalls).toHaveLength(1);
    expect((await get('/api/search?q=matrix&year=99')).status).toBe(400);
    expect((await get('/api/search?q=')).status).toBe(400);
  });

  it('search without a key says so', async () => {
    const s = createSearch({ keys: createKeys({}), fetchImpl: async () => new Response('{}') });
    const e = await s({ query: 'x' }).catch((x) => x);
    expect(e).toBeInstanceOf(SearchError);
    expect(e.status).toBe(503);
  });

  it('looks a film up, with its rated row, frames and the same director', async () => {
    const r = await get('/api/films/603');
    expect(r.status).toBe(200);
    expect(r.json.film.slug).toBe('the-matrix-1999-603');
    expect(r.json.rated).toMatchObject({ title: 'The Matrix', ids: [603], frames: 57 });
    expect(r.json.sameDirector.map((f) => f.id)).toContain(604);
    expect(r.json.sameDirector.map((f) => f.id)).not.toContain(603);
    expect((await get('/api/films/549509')).json.rated).toBeNull();
    expect((await get('/api/films/abc')).status).toBe(400);
    const missing = await get('/api/films/99999');
    expect(missing.status).toBe(502);
    expect(missing.json.error).toMatch(/no film/);
  });
});

describe.skipIf(!present)('drafts, apply and undo', () => {
  const scores = [5, 4, 4, 3, 5, 5, 5, 5, 4, 5];

  it('refuses to add a rated film; the server records what a draft is based on', async () => {
    const dup = await post('/api/drafts', {
      kind: 'add',
      tmdbId: 603,
      title: 'The Matrix',
      year: 1999,
      scores,
    });
    expect(dup.status).toBe(409);
    expect(dup.json.error).toMatch(/Already rated on line/);
    const rr = await post('/api/drafts', {
      kind: 'rerate',
      of: 673,
      tmdbId: 1,
      title: 'x',
      year: 2004,
      scores: [4, 4, 5, 4, 3, 4, 5, 5, 5, 5],
    });
    expect(rr.status).toBe(201);
    expect(rr.json.tmdbId).toBe(673);
    expect(rr.json.base).toMatchObject({
      hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      line: expect.any(Number),
      row: { tmdbId: 673 },
    });
    expect((await post(`/api/drafts/${rr.json.id}`, { kind: 'add' })).status).toBe(400);
    expect((await post(`/api/drafts/${rr.json.id}`, { base: {} })).status).toBe(400);
    await post(`/api/drafts/${rr.json.id}/delete`);
  });

  it('a draft becomes ready only with all ten scores', async () => {
    const d = await post('/api/drafts', {
      kind: 'add',
      tmdbId: 549509,
      title: 'The Brutalist',
      year: 2024,
      scores: [5, null, 4, 3, 5, 5, 5, 5, 4, 5],
    });
    expect(d.status).toBe(201);
    expect(d.json.status).toBe('draft');
    expect((await post(`/api/drafts/${d.json.id}`, { status: 'ready' })).status).toBe(400);
    const ok = await post(`/api/drafts/${d.json.id}`, {
      scores,
      status: 'ready',
      tag: 'TheBrutalist',
    });
    expect(ok.json).toMatchObject({ status: 'ready', tag: 'TheBrutalist' });
  });

  it('previews, applies through the job runner, and undoes', async () => {
    const before = readFileSync(file(), 'utf8');
    const drafts = (await get('/api/drafts')).json.drafts;
    const ready = drafts.filter((d) => d.status === 'ready').map((d) => d.id);
    const preview = await post('/api/drafts/preview', { ids: ready });
    expect(preview.json.changes).toHaveLength(1);
    expect(preview.json.changes[0]).toMatchObject({
      kind: 'add',
      after: { title: 'The Brutalist', tmdbId: 549509 },
    });

    const applied = await runJob('apply-drafts', { ids: ready, expectHash: preview.json.hash });
    expect(applied.job.state).toBe('done');
    expect(applied.job.result).toMatchObject({
      ok: true,
      backup: expect.stringMatching(/\.json$/),
    });
    const after = readFileSync(file(), 'utf8');
    expect(after).not.toBe(before);
    expect(after).toContain('"title":"The Brutalist","year":2024,"tmdbId":549509');
    expect((await get('/api/drafts')).json.drafts.find((d) => d.id === ready[0]).status).toBe(
      'applied',
    );
    const ov = (await get('/api/overview')).json;
    expect(ov.lastApply).toMatchObject({ drafts: ready, undone: false });

    const undone = await runJob('undo-apply', {});
    expect(undone.job.result).toMatchObject({ ok: true });
    expect(readFileSync(file(), 'utf8')).toBe(before);
    expect((await get('/api/drafts')).json.drafts.find((d) => d.id === ready[0]).status).toBe(
      'ready',
    );
    const again = await runJob('undo-apply', {});
    expect(again.job.result).toMatchObject({ ok: false, code: 'nothing' });
  });

  it('reports a hand edit made after the draft, then applies on confirm', async () => {
    const ready = (await get('/api/drafts')).json.drafts
      .filter((d) => d.status === 'ready')
      .map((d) => d.id);
    writeFileSync(
      file(),
      readFileSync(file(), 'utf8').replace(
        '"scores":[4,4,4,2,4,3,4,3,4,3]',
        '"scores":[4,4,4,2,4,3,4,3,4,4]',
      ),
    );
    const r = await runJob('apply-drafts', { ids: ready });
    expect(r.job.result).toMatchObject({ ok: false, code: 'changed' });
    const ok = await runJob('apply-drafts', { ids: ready, force: true });
    expect(ok.job.result.ok).toBe(true);
  });

  it('blocks a second apply while another DrXDesk process holds the job lock', async () => {
    const d = await post('/api/drafts', {
      kind: 'edit',
      of: 964318,
      tmdbId: 964318,
      title: 'Kalak (2024 cut)',
      year: 2024,
      status: 'ready',
    });
    expect(d.status).toBe(201);
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
    });
    try {
      writeFileSync(
        path.join(tmp, 'desk', 'jobs', 'lock'),
        JSON.stringify({ pid: other.pid, jobId: 'x', at: 1 }),
      );
      const r = await post('/api/actions/apply-drafts', { args: { ids: [d.json.id] } });
      expect(r.status).toBe(409);
    } finally {
      other.kill();
    }
    await new Promise((res) => setTimeout(res, 300));
    const ok = await runJob('apply-drafts', { ids: [d.json.id], force: true });
    expect(ok.job.result.ok).toBe(true);
    expect(readFileSync(file(), 'utf8')).toContain('"title":"Kalak (2024 cut)"');
  });

  it('refuses to move a film with frames to another TMDB id', async () => {
    const d = await post('/api/drafts', {
      kind: 'edit',
      of: 974576,
      tmdbId: 1203466,
      title: 'Conclave',
      year: 2024,
      status: 'ready',
    });
    const p = await post('/api/drafts/preview', { ids: [d.json.id] });
    expect(p.json.blocked[0]).toMatchObject({ reason: 'frames' });
    const r = await runJob('apply-drafts', { ids: [d.json.id], force: true });
    expect(r.job.result).toMatchObject({ ok: false, code: 'blocked' });
  });

  it('the overview counts drafts and lists rated films without frames', async () => {
    const ov = (await get('/api/overview')).json;
    expect(ov.drafts.ready).toBeGreaterThanOrEqual(1);
    expect(ov.todo.some((t) => t.id === 603)).toBe(false);
    expect(ov.todo.some((t) => t.id === 673)).toBe(true);
    expect(ov.todo.find((t) => t.id === 673).poster).toBe('/p673.jpg');
    expect(ov.frames).toBe(71);
  });
});

describe.skipIf(!present)('ratings repo desk tools (real, offline, read-only)', () => {
  const tool = (name, args) => {
    const r = spawnSync(
      process.execPath,
      [path.join(realRepo, 'scripts', 'desk', `${name}.mjs`), ...args],
      { encoding: 'utf8', timeout: 60_000 },
    );
    return { code: r.status, json: JSON.parse(r.stdout.trim().split('\n').pop()) };
  };

  it.skipIf(!cached)(
    'lookup answers a cached film with no network calls and the site slug',
    async () => {
      const { movieSlug } = await import(
        pathToFileURL(path.join(realRepo, 'shared', 'slug.mjs')).href
      );
      const r = tool('lookup', ['--tmdb', '603', '--offline']);
      expect(r.code).toBe(0);
      expect(r.json).toMatchObject({
        tmdbId: 603,
        title: 'The Matrix',
        year: 1999,
        imdbId: 'tt0133093',
        network: { tmdb: 0, omdb: 0 },
      });
      expect(r.json.slug).toBe(movieSlug('The Matrix', 1999, 603));
      expect(r.json.omdb.status).toMatch(/^(cached|nokey)$/);
      expect(Object.keys(r.json)).toEqual(
        expect.arrayContaining(['poster', 'runtime', 'genres', 'directors', 'cast', 'tmdbRating']),
      );
    },
  );

  it('lookup refuses bad input with a JSON error and exit 1', () => {
    for (const args of [['--tmdb', 'abc'], ['--tmdb', '0'], []]) {
      const r = tool('lookup', args);
      expect(r.code).toBe(1);
      expect(r.json.error).toBeTruthy();
    }
  });

  it('resolve reports found and missing ids', () => {
    const r = tool('resolve', ['--ids', '603,1']);
    expect(r.code).toBe(0);
    expect(r.json.films).toEqual([
      expect.objectContaining({ id: 603, found: true, slug: 'the-matrix-1999-603', rated: true }),
      { id: 1, found: false },
    ]);
    expect(tool('resolve', ['--ids', '1,x']).code).toBe(1);
  });
});
