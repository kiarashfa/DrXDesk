// A full rehearsal on throwaway copies, for hand-testing: rate a film, drop frames,
// apply the draft, run a release. Nothing touches the real repositories, TMDB or OMDb.
//
//   npm run rehearse                 git writes off (commit and push steps are shown)
//   npm run rehearse -- --writes     git writes on, against a stand-in git (still nothing
//                                    real is written; the live check needs an override)
//
// What it sets up in a new folder in the OS temp directory (removed when you stop it):
//   DrXRates   the real shared modules and resolve tool, the first 40 rated films, and
//              small stand-ins for the TMDB lookup, the data build and the OMDb batch
//   DrXMedia   a copy of the frame index and ledger (no images except one film's)
//   DrXDesk    its own data folder
// Search answers with a fixed list of four films, whatever you type.

import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { loadConfig } from '../src/core/config.js';
import { createKeys } from '../src/core/keys.js';
import { createFakeGit } from '../src/core/fake-git.js';
import { startServer } from '../src/server/start.js';

const writes = process.argv.includes('--writes');
const keep = process.argv.includes('--keep');
const real = await loadConfig();
const tmp = mkdtempSync(path.join(os.tmpdir(), 'drxdesk-rehearsal-'));
const rates = path.join(tmp, 'DrXRates');
const media = path.join(tmp, 'DrXMedia');

// Films the stand-in search and lookup know. The first two are new to the ratings.
const FILMS = [
  { id: 900001, title: 'Rehearsal: A New Film', year: 2026, director: 'First Director' },
  { id: 900002, title: 'Rehearsal: Another Film', year: 2025, director: 'Second Director' },
];

// ---- DrXRates
mkdirSync(path.join(rates, 'data', 'generated'), { recursive: true });
mkdirSync(path.join(rates, 'scripts', 'desk'), { recursive: true });
cpSync(path.join(real.ratesRepo, 'shared'), path.join(rates, 'shared'), { recursive: true });
cpSync(
  path.join(real.ratesRepo, 'scripts', 'desk', 'resolve.mjs'),
  path.join(rates, 'scripts', 'desk', 'resolve.mjs'),
);
const lib = await import(pathToFileURL(path.join(rates, 'shared', 'ratings.mjs')).href);
const rows = lib
  .parseRatings(readFileSync(path.join(real.ratesRepo, 'data', 'ratings.json'), 'utf8'))
  .filter((r) => !r.skip && !Array.isArray(r.tmdbId))
  .slice(0, 40);
writeFileSync(path.join(rates, 'data', 'ratings.json'), lib.serializeRatings(rows));
// The lookup knows every rehearsal film; the search finds four of them.
const asFilm = (r) => ({ id: r.tmdbId, title: r.title, year: r.year, director: 'A Director' });
const known = [...FILMS, ...rows.slice(0, 2).map(asFilm)];
writeFileSync(
  path.join(rates, 'rehearsal.json'),
  JSON.stringify({ films: [...FILMS, ...rows.map(asFilm)] }),
);
writeFileSync(
  path.join(rates, 'scripts', 'desk', 'lookup.mjs'),
  `import fs from 'node:fs';
import { movieSlug } from '../../shared/slug.mjs';
const { films } = JSON.parse(fs.readFileSync(new URL('../../rehearsal.json', import.meta.url), 'utf8'));
const id = Number(process.argv[process.argv.indexOf('--tmdb') + 1]);
const f = films.find((x) => x.id === id);
if (!f) { console.log(JSON.stringify({ error: 'The rehearsal knows only its few films' })); process.exit(1); }
console.log(JSON.stringify({ tmdbId: id, title: f.title, year: f.year, imdbId: null, poster: null, runtime: 100,
  genres: ['Drama'], directors: [{ id: 1, name: f.director }], cast: ['Someone'], omdb: { status: 'cached', ratings: null },
  tmdbRating: null, slug: movieSlug(f.title, f.year, id), network: { tmdb: 0, omdb: 0 } }));
`,
);
writeFileSync(
  path.join(rates, 'scripts', 'build-data.mjs'),
  `// Stand-in for the data build: rated films from the ratings file, frames from the frame host.
import fs from 'node:fs';
import { parseRatings } from '../shared/ratings.mjs';
import { movieSlug } from '../shared/slug.mjs';
const rows = parseRatings(fs.readFileSync('data/ratings.json', 'utf8'));
const cache = fs.existsSync('data/cache/omdb.json') ? JSON.parse(fs.readFileSync('data/cache/omdb.json', 'utf8')) : {};
const movies = rows.filter((r) => !r.skip).map((r) => ({ id: r.tmdbId, title: r.title, year: r.year,
  slug: movieSlug(r.title, r.year, r.tmdbId), myRating: { scores: r.scores }, omdb: cache[r.tmdbId] ? { imdb: 7 } : null }))
  .sort((a, b) => a.id - b.id);
fs.writeFileSync('data/generated/movies.json', JSON.stringify(movies));
const s = JSON.parse(fs.readFileSync('../DrXMedia/stills.json', 'utf8'));
const ids = new Set(movies.map((m) => String(m.id)));
fs.writeFileSync('data/generated/stills.json', JSON.stringify({ updated: s.updated,
  films: Object.fromEntries(Object.entries(s.films).filter(([id]) => ids.has(id))) }));
for (const n of ['credits', 'people', 'collections', 'directors']) fs.writeFileSync('data/generated/' + n + '.json', '[]');
fs.writeFileSync('data/generated/meta.json', JSON.stringify({ generatedAt: new Date().toISOString(),
  counts: { movies: movies.length, rated: movies.length }, omdbCoverage: { have: 0, withImdbId: 0, ratedWithOmdb: 0, limitHit: false } }, null, 2));
console.log('Rehearsal data: ' + movies.length + ' films');
`,
);
writeFileSync(
  path.join(rates, 'scripts', 'fetch-omdb-batch.mjs'),
  `// Stand-in for the OMDb batch: marks the films as fetched, without asking OMDb.
import fs from 'node:fs';
const limit = Number(process.argv[process.argv.indexOf('--limit') + 1] || 1);
const movies = JSON.parse(fs.readFileSync('data/generated/movies.json', 'utf8'));
fs.mkdirSync('data/cache', { recursive: true });
const file = 'data/cache/omdb.json';
const cache = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
let n = 0;
for (const m of movies) if (!cache[m.id] && n < limit) { cache[m.id] = true; n++; }
fs.writeFileSync(file, JSON.stringify(cache));
console.log('  Fetched this run: ' + n + ' (rehearsal)');
`,
);
// Everything already rated has OMDb data in the rehearsal.
mkdirSync(path.join(rates, 'data', 'cache'), { recursive: true });
writeFileSync(
  path.join(rates, 'data', 'cache', 'omdb.json'),
  JSON.stringify(Object.fromEntries(rows.map((r) => [r.tmdbId, true]))),
);

// ---- DrXMedia: the index and ledger, and the images of one rated film with frames
mkdirSync(path.join(media, 'stills'), { recursive: true });
for (const f of ['stills.json', 'stills-ledger.jsonl', 'index.html']) {
  if (existsSync(path.join(real.mediaRepo, f)))
    cpSync(path.join(real.mediaRepo, f), path.join(media, f));
}
const index = JSON.parse(readFileSync(path.join(media, 'stills.json'), 'utf8'));
const withFrames = rows.find((r) => index.films[String(r.tmdbId)]);
if (withFrames) {
  cpSync(
    path.join(real.mediaRepo, 'stills', String(withFrames.tmdbId)),
    path.join(media, 'stills', String(withFrames.tmdbId)),
    { recursive: true },
  );
}

const build = spawnSync(process.execPath, ['scripts/build-data.mjs'], {
  cwd: rates,
  encoding: 'utf8',
});
if (build.status !== 0) throw new Error(build.stderr);

// ---- The stand-in git takes its HEAD now: everything above counts as committed.
const fake = createFakeGit({
  [rates]: {
    ignore: ['data/cache/', 'rehearsal.json'],
    url: path.join(tmp, 'origin', 'DrXRates.git'),
  },
  [media]: { ignore: ['encoded/'], url: path.join(tmp, 'origin', 'DrXMedia.git') },
});

// Search: the same four films for any query, in TMDB's answer format.
const searchFetch = async () =>
  Response.json({
    page: 1,
    total_pages: 1,
    total_results: known.length,
    results: known.map((f) => ({
      id: f.id,
      title: f.title,
      original_title: f.title,
      release_date: `${f.year}-01-01`,
      poster_path: null,
      vote_count: 100,
    })),
  });

const desk = await startServer({
  config: {
    ratesRepo: rates,
    mediaRepo: media,
    dataDir: path.join(tmp, 'DrXDesk-data'),
    port: 4360,
  },
  keys: createKeys({ TMDB_TOKEN: 'rehearsal-only' }),
  port: 4360,
  fetchImpl: searchFetch,
  gitStub: { exec: fake.exec, env: writes ? { DRXDESK_ALLOW_GIT_WRITE: '1' } : {} },
});

console.log(`Rehearsal (${writes ? 'git writes on, against a stand-in git' : 'git writes off'})`);
console.log(`Folder: ${tmp}`);
console.log(`Open this link (works once): ${desk.launchUrl()}`);
console.log(
  `With frames already: ${withFrames ? `${withFrames.title} (${withFrames.year})` : 'none'}`,
);
console.log('Search finds: ' + known.map((f) => f.title).join(', '));
console.log(
  'Press Ctrl+C to stop; the folder is removed then' + (keep ? ' (kept: --keep)' : '') + '.',
);

const stop = async () => {
  await desk.close();
  if (!keep) rmSync(tmp, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.on('SIGBREAK', stop);
