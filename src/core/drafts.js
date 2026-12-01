// Drafts: rating changes waiting to be applied to the ratings file, kept in
// data/drafts.json (written atomically, one change at a time).
//
// A draft is { id, kind, tmdbId, title, year, scores, tag, status, createdAt, updatedAt,
// appliedAt?, base, film }:
//   kind    "add" (a new film), "rerate" (new scores), "edit" (title, year or TMDB id)
//   status  "draft" while being worked on (scores may have gaps), "ready" when complete,
//           "applied" once written to the ratings file
//   base    what the draft was made against: { hash } of the ratings file, and for
//           re-rates and edits the existing { line, row }
//   film    display details (poster, directors, slug) so lists need no extra lookups
// An autosaved film in progress is simply a draft with status "draft".

import { randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { writeFileAtomic } from './fsx.js';

export class DraftError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const KINDS = new Set(['add', 'rerate', 'edit']);
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const str = (v, max) => typeof v === 'string' && v.trim() === v && v.length > 0 && v.length <= max;

/** Validate the fields a client may set. Returns a clean object. */
export function cleanDraftInput(input, { partial = false } = {}) {
  const bad = (m) => {
    throw new DraftError(400, m);
  };
  if (input === null || typeof input !== 'object') bad('Draft must be an object');
  const out = {};
  const has = (k) => Object.hasOwn(input, k);
  if (!partial || has('kind')) {
    if (!KINDS.has(input.kind)) bad('kind must be add, rerate or edit');
    out.kind = input.kind;
  }
  if (!partial || has('tmdbId')) {
    const t = input.tmdbId;
    const ok = isId(t) || (Array.isArray(t) && t.length >= 2 && t.length <= 10 && t.every(isId));
    if (!ok) bad('tmdbId must be a positive integer (or a list of them)');
    out.tmdbId = t;
  }
  if (!partial || has('title')) {
    if (!str(input.title, 300) || [...input.title].some((c) => c.charCodeAt(0) < 0x20)) {
      bad('title must be 1 to 300 characters without leading or trailing spaces');
    }
    out.title = input.title;
  }
  if (!partial || has('year')) {
    if (!Number.isInteger(input.year) || input.year < 1880 || input.year > 2100)
      bad('year must be 1880 to 2100');
    out.year = input.year;
  }
  if (!partial || has('scores')) {
    const s = input.scores;
    if (
      !Array.isArray(s) ||
      s.length !== 10 ||
      !s.every((v) => v === null || (Number.isInteger(v) && v >= 0 && v <= 5))
    ) {
      bad('scores must be ten values, each 0 to 5 or empty');
    }
    out.scores = s.slice();
  }
  if (has('tag')) {
    if (!(
      input.tag === '' ||
      (typeof input.tag === 'string' && /^[A-Za-z0-9_]{1,120}$/.test(input.tag))
    )) {
      bad('tag must be letters, digits or _');
    }
    out.tag = input.tag;
  }
  if (has('status')) {
    if (!['draft', 'ready'].includes(input.status)) bad('status must be draft or ready');
    out.status = input.status;
  }
  if (has('film')) {
    const f = input.film ?? {};
    out.film = {
      poster: typeof f.poster === 'string' && /^\/[\w.-]{1,200}$/.test(f.poster) ? f.poster : null,
      directors: Array.isArray(f.directors)
        ? f.directors.filter((d) => str(d, 200)).slice(0, 10)
        : [],
      slug: typeof f.slug === 'string' && /^[a-z0-9-]{1,300}$/.test(f.slug) ? f.slug : null,
    };
  }
  if (has('base')) {
    const b = input.base ?? {};
    out.base = {
      hash: typeof b.hash === 'string' && /^[0-9a-f]{64}$/.test(b.hash) ? b.hash : null,
      line: Number.isInteger(b.line) && b.line > 1 ? b.line : null,
      row: b.row && typeof b.row === 'object' ? b.row : null,
    };
  }
  return out;
}

const ready = (d) => d.scores.every((v) => v !== null);

/**
 * @param {object} opts
 * @param {string} opts.file path of drafts.json
 * @param {() => number} [opts.now]
 */
export function createDraftStore({ file, now = Date.now }) {
  let chain = Promise.resolve();
  const serial = (fn) => {
    const p = chain.then(fn);
    chain = p.catch(() => {});
    return p;
  };
  const load = async () => {
    try {
      const v = JSON.parse(await fsp.readFile(file, 'utf8'));
      return Array.isArray(v) ? v : [];
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw new DraftError(500, 'drafts.json is not readable; it was left untouched');
    }
  };
  const save = (list) => writeFileAtomic(file, JSON.stringify(list, null, 2) + '\n');
  const find = (list, id) => {
    const d = list.find((x) => x.id === id);
    if (!d) throw new DraftError(404, 'No such draft');
    return d;
  };

  return {
    list: () => serial(load),

    get: (id) => serial(async () => find(await load(), id)),

    create: (input) =>
      serial(async () => {
        const clean = cleanDraftInput(input);
        if (clean.status === 'ready' && !ready(clean))
          throw new DraftError(400, 'A ready draft needs all ten scores');
        const list = await load();
        const t = now();
        const draft = {
          id: randomBytes(6).toString('hex'),
          tag: '',
          film: { poster: null, directors: [], slug: null },
          base: { hash: null, line: null, row: null },
          ...clean,
          status: clean.status ?? 'draft',
          createdAt: t,
          updatedAt: t,
        };
        list.push(draft);
        await save(list);
        return draft;
      }),

    update: (id, input) =>
      serial(async () => {
        const list = await load();
        const d = find(list, id);
        if (d.status === 'applied') throw new DraftError(409, 'This draft is already applied');
        const clean = cleanDraftInput(input, { partial: true });
        Object.assign(d, clean, { updatedAt: now() });
        if (d.status === 'ready' && !ready(d))
          throw new DraftError(400, 'A ready draft needs all ten scores');
        await save(list);
        return d;
      }),

    remove: (id) =>
      serial(async () => {
        const list = await load();
        const d = find(list, id);
        if (d.status === 'applied') throw new DraftError(409, 'Applied drafts stay as history');
        await save(list.filter((x) => x !== d));
        return { removed: id };
      }),

    /**
     * Record that applied drafts went out in a release (they stay as history).
     * @param {number[]} tmdbIds films of the release's ratings changes
     * @param {string} releaseId
     */
    markReleased: (tmdbIds, releaseId) =>
      serial(async () => {
        const list = await load();
        const t = now();
        let n = 0;
        for (const d of list) {
          const ids = Array.isArray(d.tmdbId) ? d.tmdbId : [d.tmdbId];
          if (d.status !== 'applied' || d.releasedAt || !ids.some((x) => tmdbIds.includes(x)))
            continue;
          d.releasedAt = t;
          d.releaseId = releaseId;
          n++;
        }
        if (n) await save(list);
        return n;
      }),

    /** Set the status of several drafts (used by apply and undo). */
    setStatus: (ids, status) =>
      serial(async () => {
        const list = await load();
        const t = now();
        for (const d of list) {
          if (!ids.includes(d.id)) continue;
          d.status = status;
          d.updatedAt = t;
          if (status === 'applied') d.appliedAt = t;
          else delete d.appliedAt;
        }
        await save(list);
      }),
  };
}
