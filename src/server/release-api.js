// Routes for the release and the health checks. Steps themselves run as the
// "release-run" action (a job), never here.
//
//   GET  /api/release                  the open release (or what could go out), history
//   POST /api/release/start            { frames: [ids], fullBuild } open a release
//   POST /api/release/messages         { media?, rates? } commit titles and details
//   POST /api/release/options          { fullBuild }
//   POST /api/release/override         { typed } go on although frames are not online
//   POST /api/release/accept-churn     accept the churn warnings
//   POST /api/release/abandon          close the release without finishing it
//   POST /api/health/check             { service: "tmdb" | "omdb" } test a key

import { HttpError, readJson, sendJson } from './http.js';
import { OVERRIDE_PHRASE, ReleaseError, STEPS } from '../core/release.js';

/**
 * @param {object} deps
 * @param {ReturnType<import('../core/release.js').createRelease>} deps.release
 * @param {ReturnType<import('./health.js').createHealth>} deps.health
 * @param {() => object|null} deps.currentJob
 * @param {() => boolean} deps.writesAllowed the git write gate as the git seams see it
 */
export function createReleaseApi({ release, health, currentJob, writesAllowed }) {
  const wrap = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ReleaseError) throw new HttpError(409, e.message);
      throw e;
    }
  };
  const releaseRunning = () => currentJob()?.action === 'release-run';

  async function view() {
    const R = await release.current();
    return {
      gitWrite: writesAllowed(),
      overridePhrase: OVERRIDE_PHRASE,
      steps: STEPS,
      running: releaseRunning() ? currentJob() : null,
      release: R,
      next: R ? release.nextStep(R) : null,
      candidates: R ? null : await release.candidates(),
      history: (await release.history(5)).map((h) => ({
        id: h.id,
        status: h.status,
        createdAt: h.createdAt,
        closedAt: h.closedAt,
        frames: h.frames.length,
        ratings: h.ratings.changes.length,
        run: h.repos?.rates?.run ?? null,
      })),
    };
  }

  return async function route(req, res, parts) {
    if (parts[0] === 'health' && parts[1] === 'check' && parts.length === 2) {
      if (req.method !== 'POST') return false;
      const { service } = await readJson(req);
      if (!['tmdb', 'omdb'].includes(service))
        throw new HttpError(400, 'service must be tmdb or omdb');
      sendJson(res, 200, await health.check(service));
      return true;
    }
    if (parts[0] !== 'release') return false;
    const [, sub] = parts;
    if (req.method === 'GET' && parts.length === 1) {
      sendJson(res, 200, await wrap(view));
      return true;
    }
    if (req.method !== 'POST' || parts.length !== 2) return false;
    const body = await readJson(req, 64 * 1024);
    switch (sub) {
      case 'start': {
        const ids = body.frames ?? [];
        if (
          !Array.isArray(ids) ||
          ids.length > 50 ||
          !ids.every((x) => Number.isInteger(x) && x > 0 && x < 1e10)
        )
          throw new HttpError(400, 'frames must be up to 50 TMDB ids');
        if (currentJob()) throw new HttpError(409, 'Wait for the running job to finish');
        await wrap(() => release.start({ frames: ids, fullBuild: body.fullBuild === true }));
        break;
      }
      case 'messages':
        await wrap(() => release.setMessages(body));
        break;
      case 'options':
        await wrap(() => release.setOptions({ fullBuild: body.fullBuild === true }));
        break;
      case 'override':
        if (releaseRunning()) throw new HttpError(409, 'Wait for the running step to finish');
        await wrap(() => release.override(body.typed));
        break;
      case 'accept-churn':
        await wrap(() => release.acceptChurn());
        break;
      case 'abandon':
        if (releaseRunning()) throw new HttpError(409, 'Cancel the running step first');
        await wrap(() => release.abandon());
        break;
      default:
        return false;
    }
    sendJson(res, 200, await wrap(view));
    return true;
  };
}
