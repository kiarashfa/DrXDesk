// The release on fixture repos with a fake git (exact argv and order, allowlists,
// refusals, rehearsal), fake answers for the live check and the deploy (on a fake
// clock), crash and resume, partial failures, and the churn check. The ratings repo
// fixture has the real shared modules and resolve tool, and a small build script
// that regenerates its data like the real one.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { DEFAULTS, DESK_ROOT } from '../../src/core/config.js';
import { createGit } from '../../src/core/git.js';
import { run as runProc } from '../../src/core/proc.js';
import { createFrames } from '../../src/core/frames.js';
import {
  createRelease,
  createReleaseStore,
  diffRatings,
  githubRepo,
  messageOf,
  OVERRIDE_PHRASE,
  RATES_FILES,
} from '../../src/core/release.js';
import { encodeSources } from '../../src/pipeline/encode.js';
import { publishFrames } from '../../src/pipeline/publish.js';
import { sha1, sourceKey } from '../../src/pipeline/settings.js';
import { createFakeGit } from '../../src/core/fake-git.js';
import { createDraftStore } from '../../src/core/drafts.js';

const realRates = path.resolve(DESK_ROOT, DEFAULTS.ratesRepo);
const present = existsSync(path.join(realRates, 'shared', 'ratings.mjs'));
const OPEN = { DRXDESK_ALLOW_GIT_WRITE: '1' };

const BUILD = `import fs from 'node:fs';
import { parseRatings } from '../shared/ratings.mjs';
import { movieSlug } from '../shared/slug.mjs';
const fx = JSON.parse(fs.readFileSync('fixture.json', 'utf8'));
if (fx.failBuild) { console.error('build failed on purpose'); process.exit(1); }
const rows = parseRatings(fs.readFileSync('data/ratings.json', 'utf8'));
const omdb = fs.existsSync('data/cache/omdb.json') ? JSON.parse(fs.readFileSync('data/cache/omdb.json', 'utf8')) : {};
const byId = new Map(fx.catalog.map((m) => [m.id, { ...m }]));
for (const r of rows) {
  if (r.skip) continue;
  const id = Array.isArray(r.tmdbId) ? r.tmdbId[0] : r.tmdbId;
  const m = byId.get(id) ?? { id, title: r.title, year: r.year };
  m.slug = movieSlug(m.title, m.year, id);
  m.myRating = { scores: r.scores };
  m.omdb = fx.omdbAll || omdb[id] ? { imdb: 7 } : null;
  byId.set(id, m);
}
if (fx.extraChurn) byId.get(fx.extraChurn).popularity = Math.random();
const movies = [...byId.values()].sort((a, b) => a.id - b.id);
fs.writeFileSync('data/generated/movies.json', JSON.stringify(movies));
const stills = JSON.parse(fs.readFileSync(fx.media + '/stills.json', 'utf8'));
fs.writeFileSync('data/generated/stills.json', JSON.stringify({ updated: stills.updated, films: stills.films }));
for (const n of ['credits', 'people', 'collections', 'directors']) fs.writeFileSync('data/generated/' + n + '.json', '[]');
fs.writeFileSync('data/generated/meta.json', JSON.stringify({ generatedAt: new Date().toISOString(), counts: { movies: movies.length } }, null, 2));
if (fx.extraFile) fs.writeFileSync('data/notes.txt', 'made by the build');
console.log('built ' + movies.length + ' movies');
`;
const OMDB = `import fs from 'node:fs';
const limit = Number(process.argv[process.argv.indexOf('--limit') + 1]);
const movies = JSON.parse(fs.readFileSync('data/generated/movies.json', 'utf8'));
const file = 'data/cache/omdb.json';
const cache = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
let n = 0;
for (const m of movies) if (m.myRating && !cache[m.id] && n < limit) { cache[m.id] = true; n++; }
fs.mkdirSync('data/cache', { recursive: true });
fs.writeFileSync(file, JSON.stringify(cache));
console.log('  Fetched this run: ' + n + ' (0 had no scores on OMDb)');
`;

let tmp, rates, media, data, ratingsLib, baseFake;

/** A fake git whose HEAD is the fixture as it is now. */
const makeFake = () =>
  createFakeGit({
    [rates]: {
      ignore: ['data/cache/', 'data/review/', 'fixture.json'],
      url: 'https://github.com/owner/rates.git',
    },
    [media]: { ignore: ['encoded/'], url: 'https://github.com/owner/media.git' },
  });
beforeEach(async () => {
  if (!present) return;
  tmp = mkdtempSync(path.join(tmpdir(), 'drxdesk-release-'));
  rates = path.join(tmp, 'rates');
  media = path.join(tmp, 'media');
  data = path.join(tmp, 'desk');
  ratingsLib ??= await import(pathToFileURL(path.join(realRates, 'shared', 'ratings.mjs')).href);
  mkdirSync(path.join(rates, 'data', 'generated'), { recursive: true });
  mkdirSync(path.join(rates, 'scripts', 'desk'), { recursive: true });
  cpSync(path.join(realRates, 'shared'), path.join(rates, 'shared'), { recursive: true });
  cpSync(
    path.join(realRates, 'scripts', 'desk', 'resolve.mjs'),
    path.join(rates, 'scripts', 'desk', 'resolve.mjs'),
  );
  writeFileSync(path.join(rates, 'scripts', 'build-data.mjs'), BUILD);
  writeFileSync(path.join(rates, 'scripts', 'fetch-omdb-batch.mjs'), OMDB);
  const rows = [
    { title: 'Five', year: 1999, tmdbId: 5, scores: [4, 4, 4, 4, 4, 4, 4, 4, 4, 4] },
    { title: 'Six', year: 2001, tmdbId: 6, scores: [3, 3, 3, 3, 3, 3, 3, 3, 3, 3] },
  ];
  writeFileSync(path.join(rates, 'data', 'ratings.json'), ratingsLib.serializeRatings(rows));
  fixture({
    media,
    catalog: [
      { id: 5, title: 'Five', year: 1999 },
      { id: 6, title: 'Six', year: 2001 },
      { id: 7, title: 'Seven Unrated', year: 2003 },
      { id: 900, title: 'New One', year: 2024 },
    ],
    omdbAll: false,
  });
  writeFileSync(path.join(rates, 'data', 'cache.keep'), '');
  mkdirSync(path.join(rates, 'data', 'cache'), { recursive: true });
  writeFileSync(
    path.join(rates, 'data', 'cache', 'omdb.json'),
    JSON.stringify({ 5: true, 6: true }),
  );
  rmSync(path.join(rates, 'data', 'cache.keep'));

  // Frame host: film 5 has two published frames.
  mkdirSync(media, { recursive: true });
  writeFileSync(path.join(media, 'index.html'), '<p>0 still frames from 0 films</p>\n');
  const pub = await images(5, [1, 2], path.join(tmp, 'pub'));
  await encodeSources({ encodedDir: path.join(media, 'encoded'), sources: pub });
  await publishFrames({
    mediaDir: media,
    encodedDir: path.join(media, 'encoded'),
    films: [
      {
        id: 5,
        sources: pub.map((s, i) => ({ file: `p${i}`, srcSha1: s.srcSha1, slot: i, title: null })),
      },
    ],
  });
  // The generated data as committed (built once from the committed ratings).
  const b = spawnSync(process.execPath, ['scripts/build-data.mjs'], {
    cwd: rates,
    encoding: 'utf8',
  });
  if (b.status !== 0) throw new Error(b.stderr);
  baseFake = makeFake(); // HEAD: everything above is committed
});
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

function fixture(patch) {
  const file = path.join(rates, 'fixture.json');
  const cur = existsSync(file)
    ? JSON.parse(
        String(
          spawnSync(process.execPath, [
            '-e',
            `process.stdout.write(require('fs').readFileSync(${JSON.stringify(file)}, 'utf8'))`,
          ]).stdout,
        ),
      )
    : {};
  writeFileSync(file, JSON.stringify({ ...cur, ...patch }));
}

/** Distinct test images written to a folder; returns encoder sources. */
async function images(seedBase, seeds, dir) {
  mkdirSync(dir, { recursive: true });
  const out = [];
  for (const s of seeds) {
    const svg = `<svg width="480" height="200"><rect width="100%" height="100%" fill="rgb(${(seedBase * 31 + s * 70) % 255},90,${(s * 50) % 255})"/><circle cx="${60 + s * 50}" cy="100" r="50" fill="#fff"/></svg>`;
    const buf = await sharp(Buffer.from(svg)).png().toBuffer();
    const file = path.join(dir, `${sha1(buf).slice(0, 16)}.png`);
    writeFileSync(file, buf);
    out.push({ file, src: `t/${s}`, key: sourceKey(sha1(buf)), srcSha1: sha1(buf) });
  }
  return out;
}

/** Drop frames for a film into the desk's uploads (as the upload route stores them). */
async function drop(id, seeds) {
  const dir = path.join(data, 'uploads', String(id));
  const list = await images(id, seeds, dir);
  writeFileSync(
    path.join(dir, 'index.json'),
    JSON.stringify(
      list.map((s) => ({
        file: path.basename(s.file),
        original: 'x.png',
        sha1: s.srcSha1,
        bytes: 1,
      })),
    ),
  );
}

/** Add a ratings row as an applied draft would. */
function addRow(row) {
  const file = path.join(rates, 'data', 'ratings.json');
  const rows = ratingsLib.parseRatings(
    String(
      spawnSync(process.execPath, [
        '-e',
        `process.stdout.write(require('fs').readFileSync(${JSON.stringify(file)}, 'utf8'))`,
      ]).stdout,
    ),
  );
  writeFileSync(file, ratingsLib.serializeRatings([...rows, row]));
}

function setup({
  env = OPEN,
  live = () => true,
  deploy = 'success',
  hooks = {},
  timings = {},
  fake = baseFake,
  drafts = [],
} = {}) {
  const git = {
    rates: createGit({ cwd: rates, exec: fake.exec, env }),
    media: createGit({ cwd: media, exec: fake.exec, env }),
  };
  const frames = createFrames({
    uploadsDir: path.join(data, 'uploads'),
    mediaRepo: media,
    encodedDir: path.join(media, 'encoded'),
    cacheDir: path.join(data, 'cache'),
    git: git.media,
  });
  let clock = 1_800_000_000_000;
  const fetched = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    fetched.push(u);
    if (u.startsWith('https://kiarashfa.github.io/DrXMedia/stills/'))
      return new Response(null, { status: live(u) ? 200 : 404 });
    if (u.startsWith('https://api.github.com/repos/owner/rates/actions/runs'))
      return Response.json({
        workflow_runs: [
          {
            status: 'completed',
            conclusion: deploy,
            html_url: 'https://github.com/owner/rates/actions/runs/1',
          },
        ],
      });
    throw new Error(`unexpected fetch ${u}`);
  };
  const make = () =>
    createRelease({
      config: { ratesRepo: rates, mediaRepo: media, dataDir: data },
      store: createReleaseStore({ dir: path.join(data, 'jobs', 'releases'), now: () => clock }),
      frames,
      git,
      fetchImpl,
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
      timings: { liveTimeout: 60_000, liveInterval: 10_000, ...timings },
      hooks,
      drafts: { list: async () => drafts },
    });
  const logs = [];
  const ctx = {
    signal: new AbortController().signal,
    log: (l) => logs.push(l),
    progress: () => {},
    run: (cmd, argv, opts = {}) =>
      runProc(cmd, argv, { ...opts, onLine: (s, l) => (opts.onLine?.(s, l), logs.push(l)) }),
  };
  return { fake, git, frames, release: make(), make, ctx, logs, fetched };
}

const states = (R) => Object.fromEntries(Object.entries(R.steps).map(([k, v]) => [k, v.state]));

describe.skipIf(!present)('release', () => {
  it('goes out in order: frame host add, commit, push, then the ratings repo', async () => {
    await drop(5, [3, 4]);
    await drop(900, [1]);
    addRow({
      title: 'New One',
      year: 2024,
      tmdbId: 900,
      scores: [5, 5, 5, 5, 5, 4, 4, 4, 4, 4],
      ratedAt: '2026-12-01',
    });
    const { fake, release, ctx } = setup();

    const c = await release.candidates();
    expect(c.ratings.map((x) => [x.kind, x.title])).toEqual([['add', 'New One']]);
    expect(c.frames.map((f) => [f.id, f.files])).toEqual([
      [5, 2],
      [900, 1],
    ]);

    await release.start({ frames: [5, 900] });
    let r = await release.run(ctx);
    expect(r).toMatchObject({ ok: true, next: 'mc' });
    let R = await release.current();
    expect(states(R)).toMatchObject({
      pre: 'done',
      pub: 'done',
      mc: 'ready',
      mp: 'wait',
      build: 'skip',
    });
    expect(R.frames.map((f) => [f.id, f.firstNew, f.frameNumbers])).toEqual([
      [5, 3, [3, 4]],
      [900, 1, [1]],
    ]);
    expect(fake.writes()).toEqual([]); // nothing written to git before the click

    // A click for a later button does not skip ahead.
    r = await release.run(ctx, { step: 'mp' });
    expect(r.next).toBe('mc');
    expect(fake.writes()).toEqual([]);

    await release.run(ctx, { step: 'mc' });
    await release.run(ctx, { step: 'mp' });
    R = await release.current();
    expect(states(R)).toMatchObject({
      mp: 'done',
      live: 'done',
      data: 'done',
      churn: 'done',
      rc: 'ready',
    });
    expect(R.films[900]).toMatchObject({ slug: 'new-one-2024-900', omdb: 'yes' });
    await release.run(ctx, { step: 'rc' });
    r = await release.run(ctx, { step: 'rp' });
    expect(r).toMatchObject({ ok: true, status: 'done' });

    const mediaFiles = [
      'index.html',
      'stills-ledger.jsonl',
      'stills.json',
      'stills/5/003-640.avif',
      'stills/5/003.avif',
      'stills/5/004-640.avif',
      'stills/5/004.avif',
      'stills/900/001-640.avif',
      'stills/900/001.avif',
    ];
    const ratesFiles = [
      'data/generated/meta.json',
      'data/generated/movies.json',
      'data/generated/stills.json',
      'data/ratings.json',
    ];
    const msg = (t, d) => `${t}\n\n${d}`;
    expect(fake.writes()).toEqual([
      ['media', 'add', '--', ...mediaFiles],
      [
        'media',
        'commit',
        '--only',
        '-m',
        msg('Add frames', '- Five (1999): 2 frames\n- New One (2024): 1 frame'),
        '--',
        ...mediaFiles,
      ],
      ['media', 'push', '--porcelain', 'origin', 'refs/heads/main:refs/heads/main'],
      ['rates', 'add', '--', ...ratesFiles],
      [
        'rates',
        'commit',
        '--only',
        '-m',
        msg('Update ratings', '- Add: New One (2024), 1 frame\n- Frames: Five (1999)'),
        '--',
        ...ratesFiles,
      ],
      ['rates', 'push', '--porcelain', 'origin', 'refs/heads/main:refs/heads/main'],
    ]);
    expect(await release.current()).toBeNull();
    const [done] = await release.history(1);
    expect(done.status).toBe('done');
    expect(done.repos.rates.run).toMatchObject({ conclusion: 'success' });
    // The dropped files of released films are kept apart from new drops.
    expect(existsSync(path.join(data, 'uploads', '5'))).toBe(false);
    expect(existsSync(path.join(data, 'released', done.id, '5', 'index.json'))).toBe(true);
    expect(fake.repo(media).pushed).toBe(1);
    expect(fake.repo(rates).pushed).toBe(1);
  }, 60_000);

  it('a ratings-only release never touches the frame host', async () => {
    addRow({ title: 'New One', year: 2024, tmdbId: 900, scores: [5, 5, 5, 5, 5, 4, 4, 4, 4, 4] });
    const { fake, release, ctx } = setup();
    await release.start({});
    await release.run(ctx);
    const R = await release.current();
    expect(states(R)).toMatchObject({
      pub: 'skip',
      mc: 'skip',
      mp: 'skip',
      live: 'skip',
      rc: 'ready',
    });
    await release.run(ctx, { step: 'rc' });
    await release.run(ctx, { step: 'rp' });
    expect(fake.calls.filter((c) => c.cwd === path.resolve(media))).toEqual([]);
    expect(fake.writes().map((w) => w.slice(0, 2))).toEqual([
      ['rates', 'add'],
      ['rates', 'commit'],
      ['rates', 'push'],
    ]);
  }, 60_000);

  it('preflight refuses a wrong branch, a repo behind origin, local commits and unrelated changes', async () => {
    await drop(5, [3]);
    const cases = [
      [(f) => (f.repo(rates).branch = 'feature'), /DrXRates is on branch "feature"/],
      [(f) => (f.repo(media).remoteAhead = 2), /DrXMedia is 2 commit\(s\) behind/],
      [
        (f) => f.repo(rates).commits.push({ sha: 'x'.repeat(40), subject: 'local' }),
        /1 local commit/,
      ],
      [
        () => writeFileSync(path.join(rates, 'shared', 'extra.mjs'), ''),
        /DrXRates has changes this release does not make: shared\/extra\.mjs/,
      ],
      [
        () => writeFileSync(path.join(media, 'README.md'), 'x'),
        /DrXMedia has changes this release does not make: README\.md/,
      ],
    ];
    for (const [breakIt, re] of cases) {
      const { fake, release, ctx } = setup({ fake: makeFake() });
      breakIt(fake);
      await release.start({ frames: [5] });
      const r = await release.run(ctx);
      expect(r.ok).toBe(false);
      expect(r.problems.join('\n')).toMatch(re);
      expect(states(await release.current()).pre).toBe('failed');
      expect(fake.writes()).toEqual([]);
      await release.abandon();
      rmSync(path.join(rates, 'shared', 'extra.mjs'), { force: true });
      rmSync(path.join(media, 'README.md'), { force: true });
    }
  }, 60_000);

  it('holds the ratings repo until the frames are online; a typed override lets it go on', async () => {
    await drop(900, [1]);
    addRow({ title: 'New One', year: 2024, tmdbId: 900, scores: [5, 5, 5, 5, 5, 4, 4, 4, 4, 4] });
    const { fake, release, ctx, fetched } = setup({ live: () => false });
    await release.start({ frames: [900] });
    await release.run(ctx);
    await release.run(ctx, { step: 'mc' });
    const r = await release.run(ctx, { step: 'mp' });
    expect(r).toMatchObject({ ok: false, step: 'live' });
    expect(r.error).toMatch(
      /Not online yet: https:\/\/kiarashfa\.github\.io\/DrXMedia\/stills\/900\/001\.avif/,
    );
    expect(fetched.filter((u) => u.includes('/stills/900/001.avif')).length).toBeGreaterThan(3);
    // The ratings repo push cannot run: the chain stops at the live check.
    await release.run(ctx, { step: 'rp' });
    expect(fake.writes().filter((w) => w[0] === 'rates')).toEqual([]);
    await expect(release.override('yes')).rejects.toThrow(/Type "push anyway"/);
    await release.override(OVERRIDE_PHRASE.toUpperCase());
    await release.run(ctx);
    expect(states(await release.current())).toMatchObject({ live: 'done', rc: 'ready' });
    await release.run(ctx, { step: 'rc' });
    await release.run(ctx, { step: 'rp' });
    expect(fake.repo(rates).pushed).toBe(1);
  }, 60_000);

  it('resumes after a crash right after a commit or a push without doing it twice', async () => {
    await drop(5, [3]);
    let hang = 'media-after-commit';
    const never = new Promise(() => {});
    const s = setup({ hooks: { at: (p) => (p === hang ? never : undefined) } });
    await s.release.start({ frames: [5] });
    await s.release.run(s.ctx);
    void s.release.run(s.ctx, { step: 'mc' }); // stops for good after the commit (a crash)
    await new Promise((r) => setTimeout(r, 300));
    expect(s.fake.repo(media).commits).toHaveLength(2);

    // A new process: same files, the step that was running is ready again.
    const again = s.make();
    expect(states(await again.current()).mc).toBe('ready');
    hang = 'media-after-push';
    await again.run(s.ctx, { step: 'mc' });
    expect(s.fake.repo(media).commits).toHaveLength(2); // recognised, not committed twice
    void again.run(s.ctx, { step: 'mp' });
    await new Promise((r) => setTimeout(r, 300));
    expect(s.fake.repo(media).pushed).toBe(1);

    hang = null;
    const third = s.make();
    await third.run(s.ctx, { step: 'mp' });
    const pushes = s.fake.writes().filter((w) => w[0] === 'media' && w[1] === 'push');
    expect(pushes).toHaveLength(1); // the rerun saw nothing left to push
    expect(states(await third.current())).toMatchObject({ mp: 'done', live: 'done', rc: 'ready' });
  }, 60_000);

  it('stops after a pushed frame host when the ratings data fails (safe: frames exist, unlinked)', async () => {
    await drop(5, [3]);
    const { fake, release, ctx } = setup();
    await release.start({ frames: [5] });
    await release.run(ctx);
    await release.run(ctx, { step: 'mc' });
    fixture({ failBuild: true });
    const r = await release.run(ctx, { step: 'mp' });
    expect(r).toMatchObject({ ok: false, step: 'data' });
    expect(fake.repo(media).pushed).toBe(1);
    expect(fake.writes().filter((w) => w[0] === 'rates')).toEqual([]);
    fixture({ failBuild: false });
    await release.run(ctx); // run the failed step again
    expect(states(await release.current())).toMatchObject({ data: 'done', rc: 'ready' });
  }, 60_000);

  it('stops when the frame host commit fails; nothing happens in the ratings repo', async () => {
    await drop(5, [3]);
    const { fake, release, ctx } = setup();
    fake.fail.push({
      match: (cwd, args) => cwd === path.resolve(media) && args.includes('commit'),
      stderr: 'fatal: disk full',
    });
    await release.start({ frames: [5] });
    await release.run(ctx);
    const r = await release.run(ctx, { step: 'mc' });
    expect(r).toMatchObject({ ok: false, step: 'mc' });
    expect(r.error).toMatch(/disk full/);
    expect(fake.calls.some((c) => c.cwd === path.resolve(rates) && c.args.includes('push'))).toBe(
      false,
    );
  }, 60_000);

  it('rehearses with git writes off: exact commands shown, nothing staged or pushed', async () => {
    await drop(5, [3]);
    const { fake, release, ctx } = setup({ env: {} });
    await release.start({ frames: [5] });
    await release.run(ctx);
    await release.run(ctx, { step: 'mc' });
    await release.run(ctx, { step: 'mp' });
    let R = await release.current();
    expect(states(R)).toMatchObject({
      mc: 'rehearsed',
      mp: 'rehearsed',
      live: 'rehearsed',
      data: 'done',
      rc: 'ready',
    });
    expect(R.steps.mc.commands[0]).toBe(
      'git add -- index.html stills-ledger.jsonl stills.json stills/5/003-640.avif stills/5/003.avif',
    );
    await release.run(ctx, { step: 'rc' });
    const r = await release.run(ctx, { step: 'rp' });
    expect(r.status).toBe('done');
    const [h] = await release.history(1);
    expect(states(h)).toMatchObject({ rc: 'rehearsed', rp: 'rehearsed', deploy: 'rehearsed' });
    expect(fake.writes()).toEqual([]);
    expect(existsSync(path.join(data, 'uploads', '5'))).toBe(true); // kept for the real release
  }, 60_000);

  it('reports a failed deploy with its link', async () => {
    addRow({ title: 'New One', year: 2024, tmdbId: 900, scores: [5, 5, 5, 5, 5, 4, 4, 4, 4, 4] });
    const { release, ctx } = setup({ deploy: 'failure' });
    await release.start({});
    await release.run(ctx);
    await release.run(ctx, { step: 'rc' });
    const r = await release.run(ctx, { step: 'rp' });
    expect(r).toMatchObject({ ok: false, step: 'deploy' });
    expect(r.error).toMatch(/"failure".*actions\/runs\/1/);
  }, 60_000);
});

describe.skipIf(!present)('films that are not rated yet', () => {
  const waiting = [
    { id: 'd1', kind: 'add', status: 'ready', title: 'New One', year: 2024, tmdbId: 900 },
  ];

  it('will not start with frames of a film whose draft is not applied, and says so', async () => {
    const { release } = setup({ drafts: waiting });
    await drop(900, [1, 2]);
    const c = await release.candidates();
    expect(c.frames).toMatchObject([{ id: 900, title: 'New One', year: 2024, rated: false }]);
    expect(c.unapplied).toMatchObject([{ title: 'New One', status: 'ready', tmdbId: 900 }]);
    await expect(release.start({ frames: [900] })).rejects.toThrow(
      'New One (TMDB 900) is not in the ratings file yet: its draft is ready but not applied. Apply it in Drafts, then start the release.',
    );
    expect(await release.current()).toBeNull();
  });

  it('a film that lost its row stops the data step with the reason; once rated, it goes on', async () => {
    const { release, ctx } = setup({ drafts: waiting });
    await drop(5, [3]);
    await release.start({ frames: [5] });
    await release.run(ctx);
    await release.run(ctx, { step: 'mc' });
    // Before the data step the row of film 5 disappears (say, an undo).
    const file = path.join(rates, 'data', 'ratings.json');
    const before = String(
      spawnSync(process.execPath, [
        '-e',
        `process.stdout.write(require('fs').readFileSync(${JSON.stringify(file)}, 'utf8'))`,
      ]).stdout,
    );
    writeFileSync(
      file,
      ratingsLib.serializeRatings(ratingsLib.parseRatings(before).filter((r) => r.tmdbId !== 5)),
    );
    const r = await release.run(ctx, { step: 'mp' });
    expect(r).toMatchObject({ ok: false, step: 'data' });
    expect(r.problems).toEqual([
      'TMDB 5 is not rated, so the site cannot show its frames. Rate it first, then run this step again.',
    ]);
    writeFileSync(file, before);
    await release.run(ctx);
    expect((await release.current()).steps.data.state).toBe('done');
  }, 60_000);

  it('takes ratings changes made after the release opened (a draft applied to fix it)', async () => {
    const { release, ctx, fake } = setup({ drafts: waiting });
    await drop(5, [3]);
    await release.start({ frames: [5] });
    expect((await release.current()).ratings.changes).toEqual([]);
    await release.run(ctx);
    await release.run(ctx, { step: 'mc' });
    addRow({ title: 'New One', year: 2024, tmdbId: 900, scores: [5, 5, 5, 5, 5, 4, 4, 4, 4, 4] });
    await release.run(ctx, { step: 'mp' });
    const R = await release.current();
    expect(R.steps.data.state).toBe('done');
    expect(R.ratings.changes.map((c) => [c.kind, c.title])).toEqual([['add', 'New One']]);
    expect(R.messages.rates.details).toBe(
      ['- Add: New One (2024)', '- Frames: Five (1999)'].join('\n'),
    );
    await release.run(ctx, { step: 'rc' });
    const commit = fake.writes().find((w) => w[0] === 'rates' && w[1] === 'commit');
    expect(commit).toContain('data/ratings.json');
  }, 60_000);
});

describe.skipIf(!present)('churn check', () => {
  async function toChurn(patch) {
    addRow({ title: 'New One', year: 2024, tmdbId: 900, scores: [5, 5, 5, 5, 5, 4, 4, 4, 4, 4] });
    fixture(patch);
    const s = setup();
    await s.release.start({});
    await s.release.run(s.ctx);
    return { ...s, R: await s.release.current() };
  }

  it('passes a clean one-film change', async () => {
    const { R } = await toChurn({});
    expect(R.steps.churn.state).toBe('done');
    expect(R.repos.rates.moviesChanged).toEqual({ total: 1, others: 0 });
  }, 60_000);

  it('flags a film outside the release that changed in movies.json, with the numbers', async () => {
    const { R } = await toChurn({ extraChurn: 7 });
    expect(R.steps.churn.state).toBe('warn');
    expect(R.steps.churn.warnings.join()).toMatch(
      /movies\.json changed for 2 film\(s\); 1 of them are not in this release \(for example TMDB 7\)/,
    );
  }, 60_000);

  it('flags an unexpected file and never stages it, even after accepting', async () => {
    const { R, release, ctx, fake } = await toChurn({ extraFile: true });
    expect(R.steps.churn.state).toBe('warn');
    expect(R.steps.churn.warnings[0]).toMatch(/data\/notes\.txt/);
    const r = await release.run(ctx, { step: 'rc' });
    expect(r.next).toBe('churn'); // waits for the owner
    await release.acceptChurn();
    await release.run(ctx, { step: 'rc' });
    const add = fake.writes().find((w) => w[1] === 'add');
    expect(add).not.toContain('data/notes.txt');
    expect(add.slice(2).every((p) => p === '--' || RATES_FILES.includes(p))).toBe(true);
  }, 60_000);
});

describe.skipIf(!present)('after a release', () => {
  it('marks the applied drafts of released films and watches no deploy off GitHub', async () => {
    const fake = makeFake();
    fake.repo(rates).url = path.join(tmp, 'origin-rates.git'); // a local remote
    const store = createDraftStore({ file: path.join(data, 'drafts.json') });
    const d = await store.create({
      kind: 'add',
      tmdbId: 900,
      title: 'New One',
      year: 2024,
      scores: [5, 5, 5, 5, 5, 4, 4, 4, 4, 4],
      status: 'ready',
    });
    await store.setStatus([d.id], 'applied');
    addRow({ title: 'New One', year: 2024, tmdbId: 900, scores: [5, 5, 5, 5, 5, 4, 4, 4, 4, 4] });
    const { frames, git, ctx } = setup({ fake });
    const release = createRelease({
      config: { ratesRepo: rates, mediaRepo: media, dataDir: data },
      store: createReleaseStore({ dir: path.join(data, 'jobs', 'releases') }),
      frames,
      git,
      drafts: store,
      sleep: async () => {},
    });
    await release.start({});
    await release.run(ctx);
    await release.run(ctx, { step: 'rc' });
    const r = await release.run(ctx, { step: 'rp' });
    expect(r.status).toBe('done');
    const [h] = await release.history(1);
    expect(h.steps.deploy).toMatchObject({ state: 'done', detail: /not on GitHub/ });
    const [after] = await store.list();
    expect(after).toMatchObject({ status: 'applied', releaseId: h.id });
    expect(after.releasedAt).toBeGreaterThan(0);
  }, 60_000);
});

describe('release helpers', () => {
  it('compares ratings row by row', () => {
    const a = [
      { title: 'A', year: 2000, tmdbId: 1, scores: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1] },
      { title: 'B', year: 2001, tmdbId: 2, scores: [2, 2, 2, 2, 2, 2, 2, 2, 2, 2] },
    ];
    const b = [
      { ...a[0], scores: [5, 1, 1, 1, 1, 1, 1, 1, 1, 1] },
      { ...a[1], title: 'B2' },
      { title: 'C', year: 2002, tmdbId: [3, 4], scores: a[0].scores },
    ];
    expect(diffRatings(a, b).map((d) => [d.kind, d.title, d.ids])).toEqual([
      ['rerate', 'A', [1]],
      ['edit', 'B2', [2]],
      ['add', 'C', [3, 4]],
    ]);
  });

  it('builds commit messages without long dashes, and finds the GitHub repo', () => {
    expect(
      messageOf({
        title: ' Add frames ',
        details: `- A ${String.fromCharCode(0x2014)} B (2001)`,
        on: true,
      }),
    ).toBe('Add frames\n\n- A - B (2001)');
    expect(messageOf({ title: 'Add frames', details: 'x', on: false })).toBe('Add frames');
    expect(githubRepo('https://github.com/owner/DrXRates.git')).toEqual({
      owner: 'owner',
      repo: 'DrXRates',
    });
    expect(githubRepo('git@github.com:owner/DrXMedia.git')).toEqual({
      owner: 'owner',
      repo: 'DrXMedia',
    });
    expect(githubRepo('https://example.com/x.git')).toBeNull();
  });
});
