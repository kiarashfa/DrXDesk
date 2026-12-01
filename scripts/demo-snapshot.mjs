// Writes the data the online demo runs on: src/ui/demo/snapshot.json.
//
//   npm run demo:snapshot
//
// Read from the sibling repositories (only what the public site already shows): every
// rated film with its scores, the site's details of those films plus the most voted
// films not rated yet (so the demo's search finds something new to rate), the number
// and size of the published frames per film, and the OMDb coverage figures. The demo
// build bundles this file; refresh it now and then and commit it.

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DESK_ROOT, loadConfig } from '../src/core/config.js';

const EXTRA = 400; // films not rated yet, by vote count
const config = await loadConfig();
const read = async (...p) => JSON.parse(await fsp.readFile(path.join(...p), 'utf8'));
const shared = (f) => import(pathToFileURL(path.join(config.ratesRepo, 'shared', f)).href);
const [ratingsLib, meta] = await Promise.all([shared('ratings.mjs'), shared('rating-meta.mjs')]);

const rows = ratingsLib.parseRatings(
  await fsp.readFile(path.join(config.ratesRepo, 'data', 'ratings.json'), 'utf8'),
);
const movies = await read(config.ratesRepo, 'data', 'generated', 'movies.json');
const siteMeta = await read(config.ratesRepo, 'data', 'generated', 'meta.json');
const stills = await read(config.mediaRepo, 'stills.json');

const ratedIds = new Set(rows.flatMap((r) => ratingsLib.rowIds(r)));
const film = (m) => ({
  id: m.id,
  title: m.title,
  originalTitle: m.originalTitle ?? null,
  year: m.year ?? null,
  poster: m.poster ?? null,
  runtime: m.runtime ?? null,
  genres: m.genres ?? [],
  directors: (m.directors ?? []).map((d) => d.name),
  cast: (m.cast ?? []).slice(0, 4).map((c) => c.name),
  omdb: m.omdb
    ? {
        imdb: m.omdb.imdb ?? null,
        rottenTomatoes: m.omdb.rottenTomatoes ?? null,
        metacritic: m.omdb.metacritic ?? null,
      }
    : null,
  tmdb: m.tmdbRating ?? null,
  slug: m.slug,
});
const extra = movies
  .filter((m) => !ratedIds.has(m.id) && m.poster && m.year)
  .sort((a, b) => (b.tmdbRating?.votes ?? 0) - (a.tmdbRating?.votes ?? 0))
  .slice(0, EXTRA);
const catalog = [...movies.filter((m) => ratedIds.has(m.id)), ...extra].map(film);

// Published frames: count, and the size and colour of the lead (for the greyed strip).
const frames = {};
for (const [id, f] of Object.entries(stills.films)) {
  if (!ratedIds.has(Number(id)) || !f.frames.length) continue;
  const [, w, h, colour] = f.frames[0];
  frames[id] = [f.frames.length, w, h, colour];
}

const snapshot = {
  made: new Date().toISOString().slice(0, 10),
  rated: rows.map((r) => [
    r.title,
    r.year,
    r.tmdbId,
    r.scores,
    meta.computeTotals(ratingsLib.scoresToObject(r.scores))?.overall ?? null,
    r.skip === true ? 1 : 0,
  ]),
  catalog,
  frames,
  site: {
    movies: siteMeta.counts?.movies ?? null,
    omdb: siteMeta.omdbCoverage ?? null,
  },
};
const out = path.join(DESK_ROOT, 'src', 'ui', 'demo', 'snapshot.json');
await fsp.mkdir(path.dirname(out), { recursive: true });
await fsp.writeFile(out, JSON.stringify(snapshot) + '\n');
const kb = Math.round((await fsp.stat(out)).size / 1024);
console.log(
  `demo snapshot: ${rows.length} rated, ${catalog.length} films, ${Object.keys(frames).length} with frames, ${kb} KB`,
);
