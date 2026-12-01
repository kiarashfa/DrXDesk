// Starts the local server: loopback only, first free port from the configured one,
// a fresh launch token, the job runner, the release and the health report.

import http from 'node:http';
import path from 'node:path';
import { createGuard } from './security.js';
import { createHandler } from './app.js';
import { createActions } from './actions.js';
import { createJobRunner } from '../core/jobs.js';
import { createGit, realExec } from '../core/git.js';
import { DESK_ROOT } from '../core/config.js';
import { createDraftStore } from '../core/drafts.js';
import { createSearch } from '../core/tmdb-search.js';
import { createCatalog, createStillsIndex } from '../core/rates.js';
import { createRatingsApi } from './ratings-api.js';
import { createFrames } from '../core/frames.js';
import { createFramesApi } from './frames-api.js';
import { createRelease, createReleaseStore } from '../core/release.js';
import { createReleaseApi } from './release-api.js';
import { createHealth } from './health.js';

export const BIND = '127.0.0.1';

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

/**
 * @param {object} opts
 * @param {Awaited<ReturnType<import('../core/config.js').loadConfig>>} opts.config
 * @param {ReturnType<import('../core/keys.js').createKeys>} opts.keys
 * @param {string} [opts.distDir]
 * @param {number} [opts.port] first port to try (0 = any free port, for tests)
 * @param {object} [opts.actions] action registry (tests pass their own)
 * @param {() => Promise<object>} [opts.health]
 * @param {typeof fetch} [opts.fetchImpl] for TMDB search (tests pass a fake)
 * @param {{ exec: Function, env: object }} [opts.gitStub] tests only: a fake git executor
 *   and the environment its write gate reads
 * @param {object} [opts.releaseOptions] tests only: fetchImpl, sleep, timings, hooks for
 *   the release's live and deploy checks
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
  gitStub,
  releaseOptions = {},
}) {
  const gitFor = (cwd) =>
    gitStub
      ? createGit({ cwd, exec: gitStub.exec, env: gitStub.env, redact: keys.redact })
      : createGit({ cwd, exec: realExec, redact: keys.redact });
  const git = { media: gitFor(config.mediaRepo), rates: gitFor(config.ratesRepo) };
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
    git: git.media,
  });
  const release = createRelease({
    config,
    store: createReleaseStore({ dir: path.join(config.dataDir, 'jobs', 'releases') }),
    frames,
    git,
    catalog,
    drafts: store,
    ...releaseOptions,
  });
  const healthReport = createHealth({
    config,
    keys,
    runner,
    git,
    frames,
    release,
    ...(releaseOptions.fetchImpl ? { fetchImpl: releaseOptions.fetchImpl } : {}),
  });
  const releaseApi = createReleaseApi({
    release,
    health: healthReport,
    currentJob: () => runner.current(),
    writesAllowed: () => git.rates.writesAllowed(),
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
    actions: actions ?? createActions(config, { store, stills, release }),
    routes: [ratingsApi, framesApi, releaseApi],
    distDir,
    uploadsDir,
    health: health ?? healthReport.report,
    redact: keys.redact,
    uploadLimits,
  });
  const url = `http://${BIND}:${bound}/`;
  return {
    server,
    runner,
    release,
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
