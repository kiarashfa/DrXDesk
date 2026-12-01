// The health report: both repositories, keys (presence only, and an on-demand check
// against each service), OMDb coverage and the OMDb cache folder, free disk space,
// the frame host's size meter, the last apply with its backups, and the release.
// Key values never appear in it. Slow parts (folder sizes) are cached for a while.

import { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { checkRepos, DESK_ROOT } from '../core/config.js';
import { listBackups } from '../core/apply.js';

const VERSION = JSON.parse(readFileSync(path.join(DESK_ROOT, 'package.json'), 'utf8')).version;
const SLOW_TTL = 10 * 60_000;
const LOW_DISK = 5 * 1024 ** 3;

async function folderSize(dir) {
  let files = 0;
  let bytes = 0;
  const walk = async (d) => {
    for (const e of await fsp.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) {
        files++;
        bytes += (await fsp.stat(p)).size;
      }
    }
  };
  await walk(dir);
  return { files, bytes };
}

/**
 * @param {object} deps
 * @param {{ ratesRepo: string, mediaRepo: string, dataDir: string }} deps.config
 * @param {ReturnType<import('../core/keys.js').createKeys>} deps.keys
 * @param {{ current: () => object|null }} deps.runner
 * @param {{ media: any, rates: any }} deps.git
 * @param {{ meter: () => Promise<object> }} [deps.frames]
 * @param {{ current: () => Promise<object|null>, history: (n: number) => Promise<object[]> }} [deps.release]
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {() => number} [deps.now]
 */
export function createHealth({
  config,
  keys,
  runner,
  git,
  frames,
  release,
  fetchImpl = fetch,
  now = Date.now,
}) {
  let slow = null; // { at, omdbCache, meter }
  const checks = { tmdb: null, omdb: null };

  async function slowParts() {
    if (slow && now() - slow.at < SLOW_TTL) return slow;
    const cacheDir = path.join(config.ratesRepo, 'data', 'cache', 'omdb');
    const omdbCache = existsSync(cacheDir)
      ? { present: true, ...(await folderSize(cacheDir)) }
      : { present: false, files: 0, bytes: 0 };
    slow = { at: now(), omdbCache };
    return slow;
  }

  async function disk() {
    const out = [];
    for (const [name, dir] of [
      ['DrXDesk', DESK_ROOT],
      ['DrXRates', config.ratesRepo],
      ['DrXMedia', config.mediaRepo],
    ]) {
      try {
        const s = await fsp.statfs(dir);
        out.push({ name, free: s.bavail * s.bsize, total: s.blocks * s.bsize });
      } catch {
        out.push({ name, free: null, total: null });
      }
    }
    // Repos on the same drive report the same numbers; show each drive once.
    const seen = new Set();
    return out.filter((d) => {
      const k = `${d.free}/${d.total}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  async function omdbCoverage() {
    try {
      const meta = JSON.parse(
        await fsp.readFile(path.join(config.ratesRepo, 'data', 'generated', 'meta.json'), 'utf8'),
      );
      if (!meta.omdbCoverage) return null;
      return {
        ...meta.omdbCoverage,
        rated: meta.counts?.rated ?? null,
        movies: meta.counts?.movies ?? null,
        generatedAt: meta.generatedAt ?? null,
      };
    } catch {
      return null;
    }
  }

  async function repo(name, g) {
    try {
      const st = await g.status();
      return {
        name,
        ok: true,
        branch: st.branch,
        upstream: st.upstream,
        ahead: st.ahead,
        behind: st.behind,
        changes: st.entries.length,
      };
    } catch (e) {
      return { name, ok: false, error: keys.redact(e.message) };
    }
  }

  async function report() {
    const [rates, media, s, d, cov, backups, meter, rel, hist] = await Promise.all([
      repo('DrXRates', git.rates),
      repo('DrXMedia', git.media),
      slowParts(),
      disk(),
      omdbCoverage(),
      listBackups(config.dataDir).catch(() => ({ last: null, files: [] })),
      frames ? frames.meter().catch(() => null) : null,
      release ? release.current().catch(() => null) : null,
      release ? release.history(1).catch(() => []) : [],
    ]);
    return {
      version: VERSION,
      gitWrite: git.rates.writesAllowed(),
      problems: checkRepos(config),
      repos: [rates, media],
      keys: keys.presence(),
      checks,
      job: runner.current(),
      omdb: { coverage: cov, cache: s.omdbCache },
      disk: d.map((x) => ({ ...x, low: x.free != null && x.free < LOW_DISK })),
      meter,
      backups: { last: backups.last, count: backups.files.length },
      release: rel ? { id: rel.id, status: rel.status, createdAt: rel.createdAt } : null,
      lastRelease: hist[0]
        ? { id: hist[0].id, status: hist[0].status, closedAt: hist[0].closedAt }
        : null,
    };
  }

  /**
   * Ask one service whether the key works. TMDB costs nothing; an OMDb check uses one
   * request of the daily quota, so it runs only when the owner asks.
   * @param {'tmdb'|'omdb'} service
   */
  async function check(service) {
    const at = now();
    const done = (ok, message) => (checks[service] = { ok, message, at });
    try {
      if (service === 'tmdb') {
        const headers = { Accept: 'application/json' };
        const url = new URL('https://api.themoviedb.org/3/configuration');
        if (keys.get('TMDB_TOKEN')) headers.Authorization = `Bearer ${keys.get('TMDB_TOKEN')}`;
        else if (keys.get('TMDB_API_KEY'))
          url.searchParams.set('api_key', keys.get('TMDB_API_KEY'));
        else return done(false, 'No TMDB key in DrXRates/.env');
        const r = await fetchImpl(url, { headers, signal: AbortSignal.timeout(15_000) });
        return r.ok
          ? done(true, 'TMDB answers with this key')
          : done(false, r.status === 401 ? 'TMDB refused the key' : `TMDB answered ${r.status}`);
      }
      if (service === 'omdb') {
        if (!keys.get('OMDB_API_KEY')) return done(false, 'No OMDb key in DrXRates/.env');
        const url = new URL('https://www.omdbapi.com/');
        url.searchParams.set('i', 'tt0133093');
        url.searchParams.set('apikey', keys.get('OMDB_API_KEY'));
        const r = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
        const body = await r.json().catch(() => ({}));
        if (body.Response === 'True') return done(true, 'OMDb answers with this key');
        if (/limit/i.test(body.Error ?? '')) return done(false, 'OMDb daily limit reached');
        return done(false, keys.redact(body.Error ?? `OMDb answered ${r.status}`));
      }
      throw new Error('Unknown service');
    } catch (e) {
      return done(false, keys.redact(e.name === 'TimeoutError' ? 'No answer in 15 s' : e.message));
    }
  }

  return { report, check };
}
