// Starts the local server: loopback only, first free port from the configured one,
// a fresh launch token, the job runner and the health report.

import http from 'node:http';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createGuard } from './security.js';
import { createHandler } from './app.js';
import { createActions } from './actions.js';
import { createJobRunner } from '../core/jobs.js';
import { createGit, WRITE_ENV } from '../core/git.js';
import { checkRepos, DESK_ROOT } from '../core/config.js';
import { createDraftStore } from '../core/drafts.js';
import { createSearch } from '../core/tmdb-search.js';
import { createCatalog, createStillsIndex } from '../core/rates.js';
import { createRatingsApi } from './ratings-api.js';
import { createFrames } from '../core/frames.js';
import { createFramesApi } from './frames-api.js';

export const BIND = '127.0.0.1';

const VERSION = JSON.parse(readFileSync(path.join(DESK_ROOT, 'package.json'), 'utf8')).version;

/** Listen on the first free port from `port` (up to `tries` ports). */
export function listenFrom(server, port, tries = 20) {
  return new Promise((resolve, reject) => {
    let p = port;
    const attempt = () => {
      server.once('error', onError);
      server.listen(p, BIND, () => {
        server.off('error', onError);
        resolve(server.address().port);
      });
    };
    const onError = (e) => {
      if (e.code === 'EADDRINUSE' && p !== 0 && p < port + tries - 1) {
        p += 1;
        attempt();
      } else reject(e);
    };
    attempt();
  });
}

/** Repo and key status for the health panel. Never includes key values. */
export function createHealth({ config, keys, runner }) {
  return async () => {
    const problems = checkRepos(config);
    const repo = async (name, dir) => {
      const out = { name, folder: path.basename(dir) };
      try {
        const st = await createGit({ cwd: dir }).status();
        return {
          ...out,
          ok: true,
          branch: st.branch,
          upstream: st.upstream,
          ahead: st.ahead,
          behind: st.behind,
          changes: st.entries.length,
        };
      } catch (e) {
        return { ...out, ok: false, error: keys.redact(e.message) };
      }
    };
    const [rates, media] = await Promise.all([
      repo('DrXRates', config.ratesRepo),
      repo('DrXMedia', config.mediaRepo),
    ]);
    return {
      version: VERSION,
      gitWrite: process.env[WRITE_ENV] === '1',
      problems,
      repos: [rates, media],
      keys: keys.presence(),
      job: runner.current(),
    };
  };
}

/**
 * @param {object} opts
 * @param {Awaited<ReturnType<import('../core/config.js').loadConfig>>} opts.config
 * @param {ReturnType<import('../core/keys.js').createKeys>} opts.keys
 * @param {string} [opts.distDir]
 * @param {number} [opts.port] first port to try (0 = any free port, for tests)
 * @param {object} [opts.actions] action registry (tests pass their own)
 * @param {() => Promise<object>} [opts.health]
 * @param {typeof fetch} [opts.fetchImpl] for TMDB search (tests pass a fake)
 */
export async function startServer({
  config,
  keys,
  distDir = path.join(DESK_ROOT, 'dist'),
  port = config.port,
  actions,
  health,
  uploadLimits,
  fetchImpl,
}) {
  const runner = await createJobRunner({
    dir: path.join(config.dataDir, 'jobs'),
    redact: keys.redact,
  });
  const store = createDraftStore({ file: path.join(config.dataDir, 'drafts.json') });
  const stills = createStillsIndex(config.mediaRepo);
  const catalog = createCatalog(config.ratesRepo);
  const ratingsApi = createRatingsApi({
    config,
    store,
    search: createSearch({ keys, ...(fetchImpl ? { fetchImpl } : {}) }),
    catalog,
    stills,
  });
  const encodedDir = path.join(config.mediaRepo, 'encoded');
  const uploadsDir = path.join(config.dataDir, 'uploads');
  const frames = createFrames({
    uploadsDir,
    mediaRepo: config.mediaRepo,
    encodedDir,
    cacheDir: path.join(config.dataDir, 'cache'),
    git: createGit({ cwd: config.mediaRepo }),
  });
  const framesApi = createFramesApi({
    frames,
    mediaRepo: config.mediaRepo,
    encodedDir,
    catalog,
    currentJob: () => runner.current(),
  });
  let handler = null;
  const server = http.createServer((req, res) => handler(req, res));
  server.headersTimeout = 30_000;
  server.requestTimeout = 0; // uploads and event streams may take long
  const bound = await listenFrom(server, port);
  const guard = createGuard({ port: bound });
  handler = createHandler({
    guard,
    runner,
    actions: actions ?? createActions(config, { store, stills }),
    routes: [ratingsApi, framesApi],
    distDir,
    uploadsDir,
    health: health ?? createHealth({ config, keys, runner }),
    redact: keys.redact,
    uploadLimits,
  });
  const url = `http://${BIND}:${bound}/`;
  return {
    server,
    runner,
    port: bound,
    url,
    /** The one-time link that signs the browser in. */
    launchUrl: () => (guard.token() ? `${url}auth?t=${guard.token()}` : null),
    guard,
    close: () =>
      new Promise((resolve) => {
        const current = runner.current();
        if (current) runner.cancel(current.id);
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
