// Routes for the ratings flow: overview, TMDB search, film lookup, the rated list,
// drafts and the apply preview. Writing the ratings file happens only through the
// apply and undo actions (jobs), never here.
//
//   GET  /api/overview                 counts, the draft to resume, frame to-do, last apply
//   GET  /api/search?q=&year=&page=    TMDB search, each result marked if already rated
//   GET  /api/films/:id                lookup (TMDB and OMDb through the cached tools),
//                                      the rated row if any, rated films by the same director
//   GET  /api/ratings                  every rated row with its line and total
//   GET  /api/drafts                   all drafts
//   POST /api/drafts                   create; the server fills in what the draft is based on
//   POST /api/drafts/:id               update
//   POST /api/drafts/:id/delete        delete
//   POST /api/drafts/preview           { ids } -> the changes an apply would make
//   GET  /api/backups                  the last apply and the kept backups

import { HttpError, readJson, sendJson } from './http.js';
import { CliError, ratedSummary, readRatings, runDeskTool } from '../core/rates.js';
import { SearchError } from '../core/tmdb-search.js';
import { DraftError } from '../core/drafts.js';
import { ApplyError, listBackups, previewApply } from '../core/apply.js';

const ID_RE = /^[1-9]\d{0,9}$/;
const DRAFT_ID_RE = /^[0-9a-f]{12}$/;

/**
 * @param {object} deps
 * @param {{ ratesRepo: string, mediaRepo: string, dataDir: string }} deps.config
 * @param {ReturnType<import('../core/drafts.js').createDraftStore>} deps.store
 * @param {ReturnType<import('../core/tmdb-search.js').createSearch>} deps.search
 * @param {ReturnType<import('../core/rates.js').createCatalog>} deps.catalog
 * @param {ReturnType<import('../core/rates.js').createStillsIndex>} deps.stills
 */
export function createRatingsApi({ config, store, search, catalog, stills }) {
  const { ratesRepo } = config;

  async function ratedIndex() {
    const { hash, list } = await ratedSummary(ratesRepo);
    const byId = new Map();
    for (const r of list) if (!r.skip) for (const id of r.ids) if (!byId.has(id)) byId.set(id, r);
    return { hash, list, byId };
  }

  async function overview() {
    const [drafts, { list }, frames, cat, backups] = await Promise.all([
      store.list(),
      ratedSummary(ratesRepo),
      stills(),
      catalog(),
      listBackups(config.dataDir),
    ]);
    const count = (s) => drafts.filter((d) => d.status === s).length;
    const resume =
      drafts.filter((d) => d.status === 'draft').sort((a, b) => b.updatedAt - a.updatedAt)[0] ??
      null;
    const todo = list
      .filter((r) => !r.skip && !r.ids.some((id) => (frames.get(id) ?? 0) > 0))
      .reverse()
      .map((r) => ({
        id: r.ids[0],
        title: r.title,
        year: r.year,
        line: r.line,
        poster: cat.get(r.ids[0])?.poster ?? null,
      }));
    let framesTotal = 0;
    for (const n of frames.values()) framesTotal += n;
    return {
      rated: list.filter((r) => !r.skip).length,
      frames: framesTotal,
      drafts: { draft: count('draft'), ready: count('ready'), applied: count('applied') },
      resume,
      todo,
      lastApply: backups.last,
    };
  }

  async function film(id) {
    let lookup;
    try {
      lookup = await runDeskTool(ratesRepo, 'lookup', ['--tmdb', String(id)]);
    } catch (e) {
      if (e instanceof CliError) throw new HttpError(502, e.message);
      throw e;
    }
    const [{ byId, list }, frames, cat] = await Promise.all([ratedIndex(), stills(), catalog()]);
    const r = byId.get(id);
    const names = new Set(lookup.directors.map((d) => d.name));
    const sameDirector = names.size
      ? list
          .filter(
            (x) =>
              !x.skip &&
              !x.ids.includes(id) &&
              (cat.get(x.ids[0])?.directors ?? []).some((n) => names.has(n)),
          )
          .map((x) => ({
            id: x.ids[0],
            title: x.title,
            year: x.year,
            scores: x.scores,
            overall: x.overall,
          }))
      : [];
    return {
      film: lookup,
      rated: r
        ? {
            line: r.line,
            title: r.title,
            year: r.year,
            ids: r.ids,
            scores: r.scores,
            overall: r.overall,
            frames: r.ids.reduce((n, x) => n + (frames.get(x) ?? 0), 0),
          }
        : null,
      frames: frames.get(id) ?? 0,
      sameDirector,
    };
  }

  async function createDraft(body) {
    const { byId, hash } = await ratedIndex();
    const kind = body.kind;
    const of = body.of ?? (Array.isArray(body.tmdbId) ? body.tmdbId[0] : body.tmdbId);
    if (!Number.isSafeInteger(of) || of <= 0)
      throw new HttpError(400, 'of must be the TMDB id of the rated film');
    const existing = byId.get(of);
    const input = { ...body };
    delete input.of;
    if (kind === 'add') {
      if (existing)
        throw new HttpError(409, `Already rated on line ${existing.line}; re-rate it instead`);
      input.base = { hash };
    } else {
      if (!existing) throw new HttpError(404, 'That film is not in the ratings file');
      const { rows } = await readRatings(ratesRepo);
      const row = rows[existing.line - 2];
      input.base = { hash, line: existing.line, row };
      if (kind === 'rerate') input.tmdbId = row.tmdbId;
      if (kind === 'edit' && input.scores === undefined) input.scores = row.scores;
    }
    return store.create(input);
  }

  return async function route(req, res, parts, url) {
    const [area, a, b] = parts;
    const is = (method, ...shape) =>
      req.method === method &&
      shape.length === parts.length &&
      shape.every((s, i) => s === '*' || s === parts[i]);
    try {
      if (is('GET', 'overview')) return (sendJson(res, 200, await overview()), true);
      if (is('GET', 'search')) {
        const q = url.searchParams.get('q') ?? '';
        const year = url.searchParams.get('year') || null;
        const page = Number(url.searchParams.get('page') ?? 1);
        const [found, { byId }, frames] = await Promise.all([
          search({ query: q, year, page }),
          ratedIndex(),
          stills(),
        ]);
        found.results = found.results.map((m) => {
          const r = byId.get(m.id);
          return {
            ...m,
            rated: r ? { line: r.line, overall: r.overall } : null,
            frames: frames.get(m.id) ?? 0,
          };
        });
        return (sendJson(res, 200, found), true);
      }
      if (is('GET', 'films', '*')) {
        if (!ID_RE.test(a)) throw new HttpError(400, 'TMDB id must be a positive integer');
        return (sendJson(res, 200, await film(Number(a))), true);
      }
      if (is('GET', 'ratings')) {
        const { hash, list } = await ratedSummary(ratesRepo);
        return (sendJson(res, 200, { hash, list }), true);
      }
      if (is('GET', 'drafts')) return (sendJson(res, 200, { drafts: await store.list() }), true);
      if (is('POST', 'drafts'))
        return (sendJson(res, 201, await createDraft(await readJson(req))), true);
      if (is('POST', 'drafts', 'preview')) {
        const body = await readJson(req);
        const ids = body.ids;
        if (
          !Array.isArray(ids) ||
          !ids.length ||
          ids.length > 100 ||
          !ids.every((x) => DRAFT_ID_RE.test(x))
        )
          throw new HttpError(400, 'ids must be draft ids');
        const all = await store.list();
        const drafts = ids.map((id) => all.find((d) => d.id === id)).filter(Boolean);
        return (
          sendJson(res, 200, await previewApply({ ratesRepo, drafts, frames: await stills() })),
          true
        );
      }
      if (area === 'drafts' && a && !DRAFT_ID_RE.test(a)) throw new HttpError(404, 'No such draft');
      if (is('POST', 'drafts', '*')) {
        const body = await readJson(req);
        for (const k of ['kind', 'base', 'of'])
          if (Object.hasOwn(body, k)) throw new HttpError(400, `${k} cannot change`);
        return (sendJson(res, 200, await store.update(a, body)), true);
      }
      if (is('POST', 'drafts', '*', 'delete')) {
        await readJson(req);
        return (sendJson(res, 200, await store.remove(a)), true);
      }
      if (is('GET', 'backups'))
        return (sendJson(res, 200, await listBackups(config.dataDir)), true);
      void b;
      return false;
    } catch (e) {
      if (e instanceof SearchError || e instanceof DraftError)
        throw new HttpError(e.status, e.message);
      if (e instanceof ApplyError) throw new HttpError(409, e.message);
      throw e;
    }
  };
}
