// Routes for the frame sheet. Nothing here writes into the frame host's repository:
// publishing happens only in a release. The encode job writes into its encode folder.
//
//   GET  /api/frames                      films with dropped frames, and the size meter
//   GET  /api/frames/:id                  the sheet: uploads, groups, published frames,
//                                         checks, encode state, the numbering a publish
//                                         would give
//   POST /api/frames/:id/groups           save { lead, groups }
//   POST /api/frames/:id/remove           { file } remove one dropped file
//   GET  /api/frames/:id/preview/:file    WebP of a dropped file (?size=large: full size)
//   GET  /api/frames/:id/published/:name  a published frame (NNN.avif or NNN-640.avif)
//   POST /api/frames/stop                 ask the running encode to stop after the
//                                         files in progress

import { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import { HttpError, readJson, sendBytes, sendJson } from './http.js';
import { FramesError } from '../core/frames.js';
import { GroupsError } from '../pipeline/groups.js';
import { requestStop } from '../pipeline/encode.js';

const ID_RE = /^[1-9]\d{0,9}$/;
const PUBLISHED_RE = /^\d{3,4}(-640)?\.avif$/;

/**
 * @param {object} deps
 * @param {ReturnType<import('../core/frames.js').createFrames>} deps.frames
 * @param {string} deps.mediaRepo
 * @param {string} deps.encodedDir
 * @param {() => object|null} deps.currentJob
 * @param {() => Promise<Map<number, object>>} [deps.catalog] titles and posters of rated films
 */
export function createFramesApi({ frames, mediaRepo, encodedDir, currentJob, catalog }) {
  const wrap = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof FramesError) throw new HttpError(e.status, e.message);
      if (e instanceof GroupsError) throw new HttpError(400, e.message);
      throw e;
    }
  };

  return async function route(req, res, parts, url) {
    if (parts[0] !== 'frames') return false;
    const [, id, sub, name] = parts;
    const is = (method, n) => req.method === method && parts.length === n;

    if (is('GET', 1)) {
      const [pending, meter, cat] = await Promise.all([
        frames.pending(),
        frames.meter(),
        catalog ? catalog() : new Map(),
      ]);
      const named = pending.map((p) => {
        const m = cat.get(p.id);
        return { ...p, title: m?.title ?? null, year: m?.year ?? null, poster: m?.poster ?? null };
      });
      sendJson(res, 200, { pending: named, meter });
      return true;
    }
    if (id === 'stop' && is('POST', 2)) {
      await readJson(req);
      const job = currentJob();
      if (job?.action !== 'encode-frames') throw new HttpError(409, 'No encode is running');
      await requestStop(encodedDir);
      sendJson(res, 202, { stopping: job.id });
      return true;
    }
    if (!ID_RE.test(id ?? '')) throw new HttpError(400, 'TMDB id must be a positive integer');
    const film = Number(id);

    if (is('GET', 2)) {
      sendJson(res, 200, await wrap(() => frames.sheet(film)));
      return true;
    }
    if (sub === 'groups' && is('POST', 3)) {
      const body = await readJson(req, 256 * 1024);
      sendJson(res, 200, await wrap(() => frames.saveGroups(film, body)));
      return true;
    }
    if (sub === 'remove' && is('POST', 3)) {
      const body = await readJson(req);
      sendJson(res, 200, await wrap(() => frames.remove(film, body.file)));
      return true;
    }
    if (sub === 'preview' && is('GET', 4)) {
      const large = url?.searchParams.get('size') === 'large';
      const buf = await wrap(() => frames.preview(film, name, large));
      sendBytes(res, 200, buf, 'image/webp', { maxAge: 3600 });
      return true;
    }
    if (sub === 'published' && is('GET', 4)) {
      if (!PUBLISHED_RE.test(name ?? '')) throw new HttpError(400, 'Bad frame name');
      const file = path.join(mediaRepo, 'stills', String(film), name);
      if (!existsSync(file)) throw new HttpError(404, 'No such frame');
      // Published files never change, so the browser may keep them.
      sendBytes(res, 200, await fsp.readFile(file), 'image/avif', { maxAge: 86400 });
      return true;
    }
    return false;
  };
}
