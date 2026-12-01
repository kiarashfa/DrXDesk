// Access to the ratings repo through its stable seams: the shared modules imported by
// path (ratings format, criteria and totals, slugs), the generated data read as files,
// and the JSON command-line tools in scripts/desk/ run with node (no shell).

import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { run } from './proc.js';

const modules = new Map();

/**
 * The ratings repo's shared modules.
 * @param {string} ratesRepo
 * @returns {Promise<{ ratings: any, meta: any, slug: any }>}
 */
export async function sharedModules(ratesRepo) {
  if (!modules.has(ratesRepo)) {
    const load = (f) => import(pathToFileURL(path.join(ratesRepo, 'shared', f)).href);
    modules.set(
      ratesRepo,
      Promise.all([load('ratings.mjs'), load('rating-meta.mjs'), load('slug.mjs')]).then(
        ([ratings, meta, slug]) => ({ ratings, meta, slug }),
      ),
    );
  }
  return modules.get(ratesRepo);
}

export const ratingsFile = (ratesRepo) => path.join(ratesRepo, 'data', 'ratings.json');
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/**
 * Read and validate data/ratings.json.
 * @param {string} ratesRepo
 */
export async function readRatings(ratesRepo) {
  const { ratings } = await sharedModules(ratesRepo);
  const text = await fsp.readFile(ratingsFile(ratesRepo), 'utf8');
  const rows = ratings.parseRatings(text);
  const problems = ratings.validateRatings(rows);
  return { text, rows, hash: sha256(text), problems };
}

/**
 * Rated rows with their line, first TMDB id and totals.
 * @param {string} ratesRepo
 */
export async function ratedSummary(ratesRepo) {
  const { ratings, meta } = await sharedModules(ratesRepo);
  const { rows, hash } = await readRatings(ratesRepo);
  const list = rows.map((r, i) => {
    const totals = meta.computeTotals(ratings.scoresToObject(r.scores));
    return {
      line: ratings.lineOfRow(i),
      ids: ratings.rowIds(r),
      title: r.title,
      year: r.year,
      scores: r.scores,
      overall: totals?.overall ?? null,
      skip: r.skip === true,
    };
  });
  return { hash, list };
}

export class CliError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CliError';
  }
}

/**
 * Run one of the ratings repo's desk tools and parse its JSON answer.
 * @param {string} ratesRepo
 * @param {'lookup'|'resolve'} tool
 * @param {string[]} args
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [opts]
 */
export async function runDeskTool(ratesRepo, tool, args, opts = {}) {
  const script = path.join(ratesRepo, 'scripts', 'desk', `${tool}.mjs`);
  const r = await run(process.execPath, [script, ...args], {
    cwd: ratesRepo,
    timeoutMs: opts.timeoutMs ?? 60_000,
    signal: opts.signal,
  });
  if (r.timedOut) throw new CliError(`${tool} took too long`);
  let data;
  try {
    data = JSON.parse(r.stdout.trim().split('\n').pop() || '{}');
  } catch {
    throw new CliError(
      `${tool} printed no JSON${r.stderr ? `: ${r.stderr.trim().split('\n')[0]}` : ''}`,
    );
  }
  if (r.code !== 0 || data.error)
    throw new CliError(data.error ?? `${tool} failed (exit ${r.code})`);
  return data;
}

/**
 * Data about rated films from the generated archive (posters, directors), loaded on
 * first use and reloaded when movies.json changes. Only rated films are kept.
 */
export function createCatalog(ratesRepo) {
  const file = path.join(ratesRepo, 'data', 'generated', 'movies.json');
  let cache = null; // { mtime, byId }
  return async function catalog() {
    let st;
    try {
      st = await fsp.stat(file);
    } catch {
      return new Map();
    }
    if (cache && cache.mtime === st.mtimeMs) return cache.byId;
    const movies = JSON.parse(await fsp.readFile(file, 'utf8'));
    const byId = new Map();
    for (const m of movies) {
      if (!m.myRating) continue;
      byId.set(m.id, {
        id: m.id,
        title: m.title,
        year: m.year,
        slug: m.slug,
        poster: m.poster,
        directors: (m.directors ?? []).map((d) => d.name),
      });
    }
    cache = { mtime: st.mtimeMs, byId };
    return byId;
  };
}

/** Frame counts per film from the frame host's stills.json, reloaded on change. */
export function createStillsIndex(mediaRepo) {
  const file = path.join(mediaRepo, 'stills.json');
  let cache = null;
  return async function stills() {
    let st;
    try {
      st = await fsp.stat(file);
    } catch {
      return new Map();
    }
    if (cache && cache.mtime === st.mtimeMs) return cache.counts;
    const data = JSON.parse(await fsp.readFile(file, 'utf8'));
    const counts = new Map(
      Object.entries(data.films ?? {}).map(([id, f]) => [Number(id), f.frames?.length ?? 0]),
    );
    cache = { mtime: st.mtimeMs, counts };
    return counts;
  };
}
