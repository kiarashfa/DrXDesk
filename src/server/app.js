// Request handler: security checks first, then a fixed set of routes.
//
//   GET  /auth?t=<token>            exchange the launch token for the auth cookie
//   GET  /api/health                repo state, key presence, current job
//   GET  /api/jobs                  recent jobs
//   GET  /api/jobs/:id              one job
//   GET  /api/jobs/:id/events       server-sent events: state, log lines, end
//   POST /api/jobs/:id/cancel       cancel the running job
//   POST /api/actions/:name         start a named action ({ "args": {...} })
//   POST /api/uploads/:tmdbId       one image file (see uploads.js)
//   GET  /...                       the built UI

import { BusyError } from '../core/jobs.js';
import { HttpError, readJson, sendJson } from './http.js';
import { BASE_HEADERS } from './security.js';
import { serveStatic } from './static.js';
import { receiveUpload, UPLOAD_LIMITS } from './uploads.js';

const text = (res, status, body, headers = {}) => {
  res.writeHead(status, {
    ...BASE_HEADERS,
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
};

/**
 * @param {object} deps
 * @param {ReturnType<import('./security.js').createGuard>} deps.guard
 * @param {Awaited<ReturnType<import('../core/jobs.js').createJobRunner>>} deps.runner
 * @param {Record<string, { validate: (a: object) => object, run: (ctx: object) => Promise<any> }>} deps.actions
 * @param {string} deps.distDir
 * @param {string} deps.uploadsDir
 * @param {() => Promise<object>} deps.health
 * @param {(s: string) => string} [deps.redact]
 * @param {typeof UPLOAD_LIMITS} [deps.uploadLimits]
 * @param {((req: any, res: any, parts: string[], url: URL) => Promise<boolean>)[]} [deps.routes]
 *   more API routes, tried in order after the built-in ones
 */
export function createHandler({
  guard,
  runner,
  actions,
  distDir,
  uploadsDir,
  health,
  redact = (s) => s,
  uploadLimits = UPLOAD_LIMITS,
  routes = [],
}) {
  async function api(req, res, url, host) {
    if (!guard.authed(req)) throw new HttpError(401, 'Open DrXDesk from its launcher');
    if (req.method === 'POST' && !guard.origin(req, host))
      throw new HttpError(403, 'Request refused');
    const parts = url.pathname.split('/').filter(Boolean).slice(1); // after "api"
    const [area, id, sub] = parts;
    const is = (method, ...shape) =>
      req.method === method &&
      shape.length === parts.length &&
      shape.every((s, i) => s === '*' || s === parts[i]);

    if (is('GET', 'health')) return sendJson(res, 200, await health());
    if (is('GET', 'jobs'))
      return sendJson(res, 200, { current: runner.current(), jobs: runner.list() });
    if (area === 'jobs' && id && !runner.isValidId(id)) throw new HttpError(404, 'No such job');
    if (is('GET', 'jobs', '*')) {
      const job = runner.get(id);
      if (!job) throw new HttpError(404, 'No such job');
      return sendJson(res, 200, { job, log: await runner.logOf(id) });
    }
    if (is('GET', 'jobs', '*', 'events')) return events(req, res, id);
    if (is('POST', 'jobs', '*', 'cancel')) {
      await readJson(req);
      if (!runner.cancel(id)) throw new HttpError(409, 'That job is not running');
      return sendJson(res, 202, { cancelling: id });
    }
    if (is('POST', 'actions', '*')) {
      const action = Object.hasOwn(actions, id) ? actions[id] : null;
      if (!action) throw new HttpError(404, 'Unknown action');
      const body = await readJson(req);
      const args = action.validate(body.args ?? {});
      try {
        const { job } = await runner.start(id, args, (ctx) => action.run(ctx, args));
        return sendJson(res, 202, { job });
      } catch (e) {
        if (e instanceof BusyError) throw new HttpError(409, e.message);
        throw e;
      }
    }
    if (is('POST', 'uploads', '*')) {
      if (!/^[1-9]\d{0,9}$/.test(id ?? ''))
        throw new HttpError(400, 'TMDB id must be a positive integer');
      const saved = await receiveUpload(req, {
        uploadsDir,
        tmdbId: Number(id),
        limits: uploadLimits,
      });
      return sendJson(res, saved.duplicate ? 200 : 201, saved);
    }
    void sub;
    for (const route of routes) if (await route(req, res, parts, url)) return;
    throw new HttpError(404, 'Not found');
  }

  async function events(req, res, id) {
    const job = runner.get(id);
    if (!job) throw new HttpError(404, 'No such job');
    res.writeHead(200, {
      ...BASE_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    // Subscribe before replaying so no line is lost; skip lines the replay already sent.
    const buffered = [];
    let live = false;
    const sent = new Set();
    const onEvent = (e) => {
      if (!live) return void buffered.push(e);
      if (e.type === 'log') send('log', e);
      else if (e.type === 'state') send('state', e.job);
      else if (e.type === 'end') finish();
    };
    const unsubscribe = runner.subscribe(id, onEvent);
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    const finish = () => {
      clearInterval(ping);
      unsubscribe();
      send('end', {});
      res.end();
    };
    req.on('close', () => {
      clearInterval(ping);
      unsubscribe();
    });
    send('state', job);
    for (const entry of await runner.logOf(id)) {
      sent.add(`${entry.t}|${entry.line}`);
      send('log', entry);
    }
    live = true;
    for (const e of buffered) {
      if (e.type === 'log' && sent.has(`${e.t}|${e.line}`)) continue;
      onEvent(e);
    }
    if (runner.get(id).state !== 'running' && !res.writableEnded) finish();
  }

  return async function handler(req, res) {
    try {
      const host = guard.host(req);
      if (!host) return text(res, 421, 'Unknown host');
      if (!['GET', 'HEAD', 'POST'].includes(req.method))
        return text(res, 405, 'Method not allowed');
      const url = new URL(req.url, `http://${host}`);
      const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');
      if ((isApi || url.pathname === '/auth') && !guard.fetchSite(req))
        return text(res, 403, 'Request refused');

      if (url.pathname === '/auth' && req.method === 'GET') {
        const cookie = guard.exchange(url.searchParams.get('t'));
        if (!cookie)
          return text(
            res,
            403,
            'This link has already been used. Start DrXDesk again from its launcher.',
          );
        return text(res, 303, 'Opening DrXDesk', { Location: '/', 'Set-Cookie': cookie });
      }
      if (isApi) return await api(req, res, url, host);
      if (req.method === 'POST') return text(res, 405, 'Method not allowed');
      return await serveStatic(req, res, distDir, url.pathname);
    } catch (e) {
      if (res.headersSent) return void res.end();
      if (e instanceof HttpError) return sendJson(res, e.status, { error: redact(e.message) });
      console.error(redact(e?.stack ?? String(e)));
      return sendJson(res, 500, {
        error: 'Something went wrong; see the DrXDesk window for details',
      });
    }
  };
}
