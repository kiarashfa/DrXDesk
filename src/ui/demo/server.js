// The online demo's stand-in for the local server. The demo build of the interface
// sends every API call here instead of over the network (see lib/api.js), so the same
// screens run in the browser on a snapshot of the site's data (snapshot.json).
//
// What it keeps: ratings, drafts, applies and releases in this browser's localStorage
// (Reset in the demo bar clears them); dropped images in memory only, until the page
// reloads. What it never does: write a file, run a command, or call git. Commit and push
// steps say which git commands the real desk would run, as a rehearsal does.

import snapshot from './snapshot.json';
import { version } from '../../../package.json';
import { computeTotals } from '$rates/rating-meta.mjs';
import { scoresToObject } from '$rates/ratings.mjs';
import {
  defaultGroups,
  frameOrder,
  reconcileGroups,
  validateGroups,
} from '../../pipeline/groups.js';
import { FINISHED, OVERRIDE_PHRASE, STEPS } from '../../core/release-steps.js';
import { ApiError } from '../lib/api.js';

const KEY = 'drxdesk.demo.v1';
const STILLS = 'https://kiarashfa.github.io/DrXMedia/stills/';
const FRAME_BYTES = 81_800; // average size of a published frame (full and tile)
const LIMIT = 1024 ** 3;
const NEAR = 14;
const pad = (n) => String(n).padStart(3, '0');
const today = () => new Date().toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (n) =>
  [...crypto.getRandomValues(new Uint8Array(n))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
const fail = (status, message) => {
  throw new ApiError(status, message);
};
const idsOf = (x) => (Array.isArray(x) ? x : [x]);
const norm = (s) =>
  String(s ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

// ------------------------------------------------------------------ data

const BASE_ROWS = snapshot.rated.map(([title, year, tmdbId, scores, , skip]) => ({
  title,
  year,
  tmdbId,
  scores,
  ...(skip ? { skip: true } : {}),
}));
const catalog = new Map(snapshot.catalog.map((f) => [f.id, f]));

function fresh() {
  return {
    rows: structuredClone(BASE_ROWS), // the working ratings file
    committed: structuredClone(BASE_ROWS), // the ratings file as last released
    drafts: [],
    lastApply: null,
    backupRows: null,
    release: null,
    history: [],
    published: {}, // id -> frames added by demo releases
  };
}
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && Array.isArray(s.rows) && s.snapshot === snapshot.made) return s;
  } catch {
    // storage blocked or broken: start fresh
  }
  return null;
}
let state = load() ?? fresh();
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...state, snapshot: snapshot.made }));
  } catch {
    // storage full or blocked: changes last for this page only
  }
}

/** Clear everything the visitor did. */
export function resetDemo() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing stored
  }
  for (const list of uploads.values()) for (const u of list) URL.revokeObjectURL(u.url);
  uploads.clear();
  groupsOf.clear();
  encoded.clear();
  state = fresh();
}

const overall = (scores) => computeTotals(scoresToObject(scores))?.overall ?? null;
function summary() {
  return state.rows.map((r, i) => ({
    line: i + 2,
    ids: idsOf(r.tmdbId),
    title: r.title,
    year: r.year,
    scores: r.scores,
    overall: overall(r.scores),
    skip: r.skip === true,
  }));
}
const ratedBy = (id) => summary().find((r) => !r.skip && r.ids.includes(id)) ?? null;
const published = (id) => (snapshot.frames[id]?.[0] ?? 0) + (state.published[id] ?? 0);
const posterOf = (id) => catalog.get(id)?.poster ?? null;

// ------------------------------------------------------------------ frames (in memory)

const uploads = new Map(); // id -> [{ file, original, bytes, sha1, type, addedAt, url, w, h, hash, error }]
const groupsOf = new Map(); // id -> { lead, groups, savedAt }
const encoded = new Set(); // sha1
const releasedUrls = new Map(); // "id/frame" -> object URL of a frame released in the demo

async function sha1(buf) {
  const d = await crypto.subtle.digest('SHA-1', buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** 256-bit difference hash of an image, as the desk computes it (17 x 16 grey). */
function dhash(bitmap) {
  const c = document.createElement('canvas');
  c.width = 17;
  c.height = 16;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bitmap, 0, 0, 17, 16);
  const px = g.getImageData(0, 0, 17, 16).data;
  const grey = (x, y) => {
    const i = (y * 17 + x) * 4;
    return 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
  };
  const bits = new Uint8Array(32);
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++) {
      const i = y * 16 + x;
      if (grey(x, y) > grey(x + 1, y)) bits[i >> 3] |= 1 << (i & 7);
    }
  return bits;
}
const ham = (a, b) => {
  let d = 0;
  for (let i = 0; i < 32; i++) for (let v = a[i] ^ b[i]; v; v >>= 1) d += v & 1;
  return d;
};

const TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/tiff': 'tif',
  'image/bmp': 'bmp',
};

/** Take one dropped file, like the upload route. */
export async function upload(id, file) {
  const ext =
    TYPES[file.type] ?? /\.(png|jpe?g|webp|tiff?|bmp)$/i.exec(file.name)?.[1]?.toLowerCase();
  if (!ext) fail(415, 'Not an image (PNG, JPG, WebP, TIFF or BMP)');
  if (file.size > 60 * 1024 * 1024) fail(413, 'File too large');
  const list = uploads.get(id) ?? [];
  if (list.length >= 200) fail(409, 'This film already has 200 uploaded files');
  const sum = await sha1(await file.arrayBuffer());
  const name = `${sum.slice(0, 16)}.${ext.replace('jpeg', 'jpg').replace('tiff', 'tif')}`;
  const old = list.find((u) => u.sha1 === sum);
  if (old) return { ...old, duplicate: true };
  const entry = {
    file: name,
    original: file.name,
    bytes: file.size,
    sha1: sum,
    type: ext,
    addedAt: new Date().toISOString(),
    url: URL.createObjectURL(file),
  };
  try {
    const bitmap = await createImageBitmap(file);
    entry.w = bitmap.width;
    entry.h = bitmap.height;
    entry.hash = dhash(bitmap);
    bitmap.close();
  } catch {
    entry.error = 'Cannot read this image in the browser';
  }
  list.push(entry);
  uploads.set(id, list);
  return { ...visible(entry), duplicate: false };
}
/** An upload as the server reports it (without the page-only URL and hash). */
const visible = (u) =>
  Object.fromEntries(Object.entries(u).filter(([k]) => k !== 'url' && k !== 'hash'));
export const previewUrl = (id, file) => uploads.get(id)?.find((u) => u.file === file)?.url ?? '';
export const publishedUrl = (id, frame, large) =>
  releasedUrls.get(`${id}/${frame}`) ?? `${STILLS}${id}/${pad(frame)}${large ? '' : '-640'}.avif`;

function groupsFor(id) {
  const files = (uploads.get(id) ?? []).map((u) => u.file);
  const saved = groupsOf.get(id);
  return saved
    ? { saved: true, savedAt: saved.savedAt, ...reconcileGroups(saved, files) }
    : { saved: false, savedAt: null, ...defaultGroups(files) };
}

function sheet(id) {
  const list = uploads.get(id) ?? [];
  const g = groupsFor(id);
  const n = published(id);
  const [, pw = 1920, ph = 800, colour = '222222'] = snapshot.frames[id] ?? [];
  const pubFrames = Array.from({ length: n }, (_, i) => ({
    frame: i + 1,
    w: pw,
    h: ph,
    colour,
    group: i === 0 ? 0 : Math.ceil(i / 4),
    scene: -1,
    hash: null,
  }));
  // Checks: near duplicates among the dropped files, aspect ratios, small and unreadable.
  const near = [];
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      if (!list[i].hash || !list[j].hash) continue;
      const d = ham(list[i].hash, list[j].hash);
      if (d <= NEAR) near.push({ a: list[i].file, b: list[j].file, distance: d });
    }
  const ratios = [...(n ? [pw / ph] : []), ...list.filter((u) => u.w).map((u) => u.w / u.h)].sort();
  const typical = ratios.length ? ratios[ratios.length >> 1] : null;
  const aspect = [];
  for (const u of list) {
    if (!u.w) continue;
    const r = Math.round((u.w / u.h) * 100) / 100;
    if (r < 1.2 || r > 2.8)
      aspect.push({ file: u.file, ratio: r, why: 'unusual for a film frame' });
    else if (typical && Math.abs(r - typical) / typical > 0.08)
      aspect.push({
        file: u.file,
        ratio: r,
        typical: Math.round(typical * 100) / 100,
        why: 'differs from the other frames of this film',
      });
  }
  // The numbering a publish would give.
  let next = n + 1;
  let group = n ? Math.ceil((n - 1) / 4) : -1;
  const slots = new Map();
  const frames = frameOrder(g).map((o) => {
    if (!slots.has(o.slot)) slots.set(o.slot, ++group);
    return { file: o.file, frame: next++, group: slots.get(o.slot), title: o.title, state: 'new' };
  });
  const problems = frames
    .filter((f) => !encoded.has(list.find((u) => u.file === f.file)?.sha1))
    .map((f) => `${id}/${pad(f.frame)} (${f.file}): not encoded (full and thumb)`);
  const done = list.filter((u) => encoded.has(u.sha1)).length;
  return {
    id,
    uploads: list.map(visible),
    groups: g,
    published: { scenes: [], frames: pubFrames },
    encode: { full: done, thumb: done, total: list.length },
    warnings: {
      near,
      aspect,
      small: list
        .filter((u) => u.w && Math.max(u.w, u.h) < 1280)
        .map((u) => ({ file: u.file, w: u.w, h: u.h })),
      unreadable: list.filter((u) => u.error).map((u) => ({ file: u.file, error: u.error })),
    },
    plan: list.length ? { frames, notes: [], problems, leadKept: n > 0 } : null,
  };
}

function pending() {
  return [...uploads.entries()]
    .filter(([, list]) => list.length)
    .map(([id, list]) => {
      const f = catalog.get(id);
      const done = list.filter((u) => encoded.has(u.sha1)).length;
      return {
        id,
        files: list.length,
        bytes: list.reduce((s, u) => s + u.bytes, 0),
        savedAt: groupsOf.get(id)?.savedAt ?? null,
        encode: { full: done, thumb: done, total: list.length },
        title: f?.title ?? null,
        year: f?.year ?? null,
        poster: f?.poster ?? null,
      };
    });
}
function meter() {
  const frames = Object.keys(snapshot.frames).reduce((s, id) => s + published(Number(id)), 0);
  const stills = frames * FRAME_BYTES;
  const waiting = pending().reduce((s, p) => s + p.files * FRAME_BYTES, 0);
  const share = (stills + waiting) / LIMIT;
  return {
    limit: LIMIT,
    warnAt: 0.85,
    stills,
    waiting,
    estimated: true,
    share,
    warn: share > 0.85,
    pack: stills,
    packShare: stills / LIMIT,
    packWarn: stills / LIMIT > 0.85,
  };
}

// ------------------------------------------------------------------ drafts and apply

const KINDS = new Set(['add', 'rerate', 'edit']);
function clean(input, partial) {
  const out = {};
  const has = (k) => Object.hasOwn(input, k);
  if (!partial || has('kind')) {
    if (!KINDS.has(input.kind)) fail(400, 'kind must be add, rerate or edit');
    out.kind = input.kind;
  }
  for (const k of ['tmdbId', 'title', 'year', 'scores', 'tag', 'status', 'film'])
    if (has(k)) out[k] = input[k];
  if (has('scores') && (!Array.isArray(out.scores) || out.scores.length !== 10))
    fail(400, 'scores must be ten values, each 0 to 5 or empty');
  if (has('status') && !['draft', 'ready'].includes(out.status))
    fail(400, 'status must be draft or ready');
  return out;
}
const ready = (d) => d.scores.every((v) => v !== null);

function createDraft(body) {
  const of = body.of ?? idsOf(body.tmdbId)[0];
  const existing = ratedBy(of);
  const input = clean(body, false);
  const t = Date.now();
  if (input.kind === 'add') {
    if (existing) fail(409, `Already rated on line ${existing.line}; re-rate it instead`);
    input.base = { hash: 'demo', line: null, row: null };
  } else {
    if (!existing) fail(404, 'That film is not in the ratings file');
    const row = state.rows[existing.line - 2];
    input.base = { hash: 'demo', line: existing.line, row: structuredClone(row) };
    if (input.kind === 'rerate') input.tmdbId = row.tmdbId;
    if (input.kind === 'edit' && input.scores === undefined) input.scores = row.scores;
  }
  if (input.status === 'ready' && !ready(input)) fail(400, 'A ready draft needs all ten scores');
  const d = {
    id: hex(6),
    tag: '',
    film: { poster: null, directors: [], slug: null },
    ...input,
    status: input.status ?? 'draft',
    createdAt: t,
    updatedAt: t,
  };
  state.drafts.push(d);
  save();
  return d;
}
function findDraft(id) {
  return state.drafts.find((x) => x.id === id) ?? fail(404, 'No such draft');
}

function plan(ids) {
  const drafts = ids.map((id) => state.drafts.find((d) => d.id === id)).filter(Boolean);
  const changes = [];
  const blocked = [];
  const noops = [];
  let appended = 0;
  for (const d of drafts) {
    if (d.status === 'applied') {
      noops.push(d.id);
      continue;
    }
    const at = state.rows.findIndex(
      (r) => !r.skip && idsOf(r.tmdbId).some((x) => idsOf(d.tmdbId).includes(x)),
    );
    if (d.kind === 'add') {
      if (at >= 0) {
        blocked.push({ draftId: d.id, message: `${d.title} is already rated on line ${at + 2}` });
        continue;
      }
      changes.push({
        draftId: d.id,
        kind: 'add',
        line: state.rows.length + 2 + appended++,
        before: null,
        after: {
          title: d.title,
          year: d.year,
          tmdbId: d.tmdbId,
          scores: d.scores,
          ratedAt: today(),
        },
      });
    } else {
      if (at < 0) {
        blocked.push({ draftId: d.id, message: `${d.title} is no longer in the ratings file` });
        continue;
      }
      const before = state.rows[at];
      const after =
        d.kind === 'rerate'
          ? { ...before, scores: d.scores }
          : { ...before, title: d.title, year: d.year, tmdbId: d.tmdbId };
      if (JSON.stringify(after) === JSON.stringify(before)) noops.push(d.id);
      else changes.push({ draftId: d.id, kind: d.kind, line: at + 2, before, after });
    }
  }
  return { hash: 'demo', changes, blocked, noops, changedSinceDraft: [] };
}

// ------------------------------------------------------------------ release

const KIND_WORD = {
  add: 'Add',
  rerate: 'Re-rate',
  edit: 'Fix',
  change: 'Change',
  remove: 'Remove',
};
function ratingsChanges() {
  const out = [];
  const a = state.committed;
  const b = state.rows;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i];
    const y = b[i];
    if (!x)
      out.push({ kind: 'add', line: i + 2, title: y.title, year: y.year, ids: idsOf(y.tmdbId) });
    else if (!y)
      out.push({ kind: 'remove', line: i + 2, title: x.title, year: x.year, ids: idsOf(x.tmdbId) });
    else if (JSON.stringify(x) !== JSON.stringify(y)) {
      const rerate = JSON.stringify(x.scores) !== JSON.stringify(y.scores);
      out.push({
        kind: rerate ? 'rerate' : 'edit',
        line: i + 2,
        title: y.title,
        year: y.year,
        ids: idsOf(y.tmdbId),
      });
    }
  }
  return out;
}
function candidates() {
  return {
    ratings: ratingsChanges(),
    frames: pending().map((p) => ({ ...p, rated: !!ratedBy(p.id) })),
    unapplied: state.drafts
      .filter((d) => d.status !== 'applied')
      .map((d) => ({
        id: d.id,
        kind: d.kind,
        status: d.status,
        title: d.title,
        year: d.year,
        tmdbId: d.tmdbId,
      })),
  };
}
function messages(R) {
  const framesOf = new Map(R.frames.map((f) => [f.id, f.count]));
  const n = (c) => `${c} frame${c === 1 ? '' : 's'}`;
  const listed = new Set(R.ratings.changes.map((c) => c.ids[0]));
  return {
    media: {
      title: 'Add frames',
      on: true,
      details: R.frames.map((f) => `- ${f.title} (${f.year}): ${n(f.count)}`).join('\n'),
    },
    rates: {
      title: 'Update ratings',
      on: true,
      details: [
        ...R.ratings.changes.map(
          (c) =>
            `- ${KIND_WORD[c.kind]}: ${c.title} (${c.year})${framesOf.has(c.ids[0]) ? `, ${n(framesOf.get(c.ids[0]))}` : ''}`,
        ),
        ...R.frames.filter((f) => !listed.has(f.id)).map((f) => `- Frames: ${f.title} (${f.year})`),
      ].join('\n'),
    },
  };
}
function startRelease({ frames: ids = [], fullBuild = false }) {
  if (state.release) fail(409, 'A release is already open. Finish or abandon it first.');
  const c = candidates();
  const pick = c.frames.filter((f) => ids.includes(f.id));
  if (!pick.length && !c.ratings.length)
    fail(409, 'Nothing to release: no ratings changes and no frames chosen.');
  const unrated = pick.filter((f) => !f.rated);
  if (unrated.length) {
    const d = c.unapplied.find((x) => idsOf(x.tmdbId).includes(unrated[0].id));
    fail(
      409,
      d
        ? `${d.title} (TMDB ${unrated[0].id}) is not in the ratings file yet: its draft is ${d.status === 'ready' ? 'ready' : 'saved'} but not applied. Apply it in Drafts, then start the release.`
        : `TMDB ${unrated[0].id} is not rated, so the site cannot show its frames.`,
    );
  }
  const R = {
    id: `r-${today().replace(/-/g, '')}-${hex(3)}`,
    status: 'open',
    createdAt: Date.now(),
    options: { fullBuild: !!fullBuild },
    ratings: { changes: c.ratings },
    frames: pick.map((f) => ({ id: f.id, title: f.title, year: f.year, count: f.files })),
    steps: {},
    repos: { media: {}, rates: {} },
    live: { overridden: false },
    films: {},
  };
  for (const s of STEPS)
    R.steps[s.id] = {
      state: (s.frames && !pick.length) || (s.optional && !R.options.fullBuild) ? 'skip' : 'wait',
    };
  R.steps.pre.state = 'ready';
  R.messages = messages(R);
  state.release = R;
  save();
}
function nextStep(R) {
  for (const s of STEPS) {
    const st = R.steps[s.id];
    if (FINISHED.has(st.state)) continue;
    if (st.state === 'wait') st.state = 'ready';
    return s.id;
  }
  return null;
}
const msgOf = (m) => (m.on && m.details.trim() ? `${m.title}\n\n${m.details}` : m.title);
function would(paths, m) {
  return `Demo: the desk would run git add -- ${paths.join(' ')}; git commit --only -m "${msgOf(m).split('\n')[0]}" -- ${paths.join(' ')}`;
}

async function stepWork(R, id, ctx) {
  const wait = async (ms, label) => {
    const n = 8;
    for (let i = 1; i <= n; i++) {
      if (ctx.signal.aborted) fail(409, 'Cancelled');
      ctx.progress({ done: i, total: n, label });
      await sleep(ms / n);
    }
  };
  const frameCount = R.frames.reduce((s, f) => s + f.count, 0);
  switch (id) {
    case 'pre':
      ctx.log('DrXMedia: fetching origin/main (demo)');
      ctx.log('DrXRates: fetching origin/main (demo)');
      await wait(700, 'Checking both repositories');
      return {
        state: 'done',
        detail: 'On main, clean except this release, not behind origin/main',
      };
    case 'pub': {
      await wait(1200, 'Encoding and publishing');
      for (const f of R.frames) {
        f.firstNew = published(f.id) + 1;
        f.frameNumbers = Array.from({ length: f.count }, (_, i) => f.firstNew + i);
      }
      R.repos.media.publish = {
        copies: frameCount * 2,
        bytes: frameCount * FRAME_BYTES,
        ledgerAdded: frameCount,
        notes: [],
      };
      R.repos.media.meter = { share: meter().share };
      return {
        state: 'done',
        detail: `${frameCount} frames, ${frameCount * 2} files, ${((frameCount * FRAME_BYTES) / 1e6).toFixed(1)} MB, ledger +${frameCount}`,
      };
    }
    case 'mc': {
      const paths = [
        'index.html',
        'stills-ledger.jsonl',
        'stills.json',
        ...R.frames.map((f) => `stills/${f.id}/`),
      ];
      return { state: 'rehearsed', detail: would(paths, R.messages.media) };
    }
    case 'mp':
    case 'rp':
      return {
        state: 'rehearsed',
        detail: 'Demo: the desk would run git push origin refs/heads/main:refs/heads/main',
      };
    case 'live':
      return { state: 'rehearsed', detail: 'Demo: nothing was pushed, so nothing to check online' };
    case 'data': {
      await wait(1500, 'Building the site data');
      const ids = [
        ...new Set([...R.ratings.changes.map((c) => c.ids[0]), ...R.frames.map((f) => f.id)]),
      ];
      for (const fid of ids) {
        const f = catalog.get(fid);
        R.films[fid] = {
          slug: f?.slug ?? null,
          omdb: f?.omdb ? 'yes' : 'missing',
          title: f?.title ?? null,
          year: f?.year ?? null,
        };
      }
      return { state: 'done', detail: `Data built; ${ids.length} film(s) resolve` };
    }
    case 'churn':
      await wait(400, 'Comparing the changed files');
      R.repos.rates.changed = [
        'data/generated/meta.json',
        'data/generated/movies.json',
        ...(R.frames.length ? ['data/generated/stills.json'] : []),
        ...(R.ratings.changes.length ? ['data/ratings.json'] : []),
      ];
      return {
        state: 'done',
        detail: `Only expected files changed: ${R.repos.rates.changed.length}`,
      };
    case 'build':
      await wait(2000, 'Building the site');
      return { state: 'done', detail: 'The site builds' };
    case 'rc':
      return {
        state: 'rehearsed',
        detail: would(R.repos.rates.changed ?? ['data/ratings.json'], R.messages.rates),
      };
    case 'deploy':
      return { state: 'rehearsed', detail: 'Demo: nothing was pushed, so no deploy' };
  }
  return { state: 'done' };
}

async function releaseRun(ctx, { step: clicked } = {}) {
  const R = state.release ?? fail(409, 'No release is open');
  let id = nextStep(R);
  let ran = 0;
  while (id) {
    const def = STEPS.find((s) => s.id === id);
    if (R.steps[id].state === 'warn') break;
    if (def.button && clicked !== id) break;
    clicked = null;
    R.steps[id] = { state: 'run', startedAt: Date.now() };
    save();
    try {
      R.steps[id] = { ...(await stepWork(R, id, ctx)), endedAt: Date.now() };
    } catch (e) {
      R.steps[id] = {
        state: ctx.signal.aborted ? 'ready' : 'failed',
        error: e.message,
        endedAt: Date.now(),
      };
      save();
      return { ok: false, step: id, error: e.message };
    }
    ran++;
    id = nextStep(R);
    save();
  }
  if (!id) {
    // Finished: the ratings now count as released, and the frames as published.
    R.status = 'done';
    R.closedAt = Date.now();
    state.committed = structuredClone(state.rows);
    for (const f of R.frames) {
      const list = uploads.get(f.id) ?? [];
      list.forEach((u, i) => releasedUrls.set(`${f.id}/${f.firstNew + i}`, u.url));
      state.published[f.id] = (state.published[f.id] ?? 0) + list.length;
      uploads.delete(f.id);
      groupsOf.delete(f.id);
    }
    const released = new Set(R.ratings.changes.map((c) => c.ids[0]));
    for (const d of state.drafts)
      if (d.status === 'applied' && idsOf(d.tmdbId).some((x) => released.has(x)))
        d.releasedAt ??= Date.now();
    state.history.unshift(R);
    state.release = null;
    save();
  }
  return { ok: true, ran, next: id, status: R.status };
}
function releaseView() {
  const R = state.release;
  return {
    gitWrite: false,
    overridePhrase: OVERRIDE_PHRASE,
    steps: STEPS,
    running: current?.action === 'release-run' ? current : null,
    release: R,
    next: R ? nextStep(structuredClone(R)) : null,
    candidates: R ? null : candidates(),
    history: state.history.slice(0, 5).map((h) => ({
      id: h.id,
      status: h.status,
      createdAt: h.createdAt,
      closedAt: h.closedAt,
      frames: h.frames.length,
      ratings: h.ratings.changes.length,
      run: null,
    })),
  };
}

// ------------------------------------------------------------------ jobs

let current = null;
let controller = null;
let stopEncode = false;
const jobs = new Map();

const ACTIONS = {
  async 'apply-drafts'(ctx, { ids }) {
    const p = plan(ids);
    if (p.blocked.length) return { ok: false, code: 'blocked', message: p.blocked[0].message };
    state.backupRows = structuredClone(state.rows);
    for (const c of p.changes) {
      if (c.kind === 'add') state.rows.push(c.after);
      else state.rows[c.line - 2] = c.after;
      ctx.log(`line ${c.line}: ${c.after.title} (${c.after.year})`);
    }
    const t = Date.now();
    for (const d of state.drafts)
      if ([...p.changes.map((c) => c.draftId), ...p.noops].includes(d.id))
        Object.assign(d, { status: 'applied', appliedAt: t, updatedAt: t });
    state.lastApply = {
      at: t,
      drafts: p.changes.map((c) => c.draftId),
      backup: 'demo backup',
      undone: false,
    };
    save();
    await sleep(300);
    return { ok: true, changes: p.changes, noops: p.noops, backup: 'demo backup', hash: 'demo' };
  },
  async 'undo-apply'() {
    const last = state.lastApply;
    if (!last || last.undone || !state.backupRows)
      return { ok: false, code: 'nothing', message: 'There is no apply to undo' };
    state.rows = state.backupRows;
    state.backupRows = null;
    for (const d of state.drafts)
      if (last.drafts.includes(d.id)) Object.assign(d, { status: 'ready', appliedAt: undefined });
    last.undone = true;
    save();
    return { ok: true };
  },
  async 'encode-frames'(ctx, { ids }) {
    stopEncode = false;
    const todo = ids.flatMap((id) => (uploads.get(id) ?? []).filter((u) => !encoded.has(u.sha1)));
    const total = ids.reduce((s, id) => s + (uploads.get(id) ?? []).length * 2, 0);
    let done = total - todo.length * 2;
    ctx.progress({ done, total, label: 'Encoding' });
    for (const u of todo) {
      for (const kind of ['full', 'thumb']) {
        if (stopEncode || ctx.signal.aborted) return { ok: true, stopped: true, verify: null };
        await sleep(kind === 'full' ? 260 : 120);
        ctx.log(`progress ${++done}/${total} ${kind} in-${u.sha1.slice(0, 16)}`);
        ctx.progress({ done, total, label: 'Encoding' });
      }
      encoded.add(u.sha1);
    }
    return { ok: true, stopped: false, verify: { ok: total, pending: 0, damaged: 0 } };
  },
  'release-run': (ctx, args) => releaseRun(ctx, args),
};

/** Run an action as a job; resolves with the finished job, like lib/api.js runAction. */
export async function runAction(name, args = {}, onLog = () => {}, onState = () => {}) {
  if (!ACTIONS[name]) fail(404, 'Unknown action');
  if (current) fail(409, 'Another job is running. Wait for it to finish or cancel it.');
  const job = {
    id: `${today().replace(/-/g, '')}-000000-${hex(3)}`,
    action: name,
    args,
    state: 'running',
    startedAt: Date.now(),
  };
  const log = [];
  jobs.set(job.id, { job, log });
  current = job;
  controller = new AbortController();
  const ctx = {
    signal: controller.signal,
    log: (line) => {
      const e = { t: Date.now(), s: 'info', line };
      log.push(e);
      onLog(e);
    },
    progress: (p) => {
      job.progress = p;
      onState({ ...job });
    },
  };
  onState({ ...job });
  try {
    job.result = await ACTIONS[name](ctx, args);
    job.state = controller.signal.aborted ? 'cancelled' : 'done';
  } catch (e) {
    job.state = controller.signal.aborted ? 'cancelled' : 'failed';
    job.error = e.message;
  } finally {
    job.endedAt = Date.now();
    current = null;
    controller = null;
  }
  onState({ ...job });
  return job;
}

// ------------------------------------------------------------------ routes

function health() {
  const changes = ratingsChanges().length;
  return {
    version,
    demo: true,
    gitWrite: false,
    problems: [],
    repos: [
      {
        name: 'DrXRates',
        ok: true,
        branch: 'main',
        upstream: 'origin/main',
        ahead: 0,
        behind: 0,
        changes: changes ? 1 : 0,
      },
      {
        name: 'DrXMedia',
        ok: true,
        branch: 'main',
        upstream: 'origin/main',
        ahead: 0,
        behind: 0,
        changes: 0,
      },
    ],
    keys: { tmdb: true, omdb: true },
    checks: checks,
    job: current,
    omdb: {
      coverage: snapshot.site.omdb
        ? {
            ...snapshot.site.omdb,
            rated: state.rows.filter((r) => !r.skip).length,
            movies: snapshot.site.movies,
          }
        : null,
      cache: {
        present: true,
        files: snapshot.site.omdb?.have ?? 0,
        bytes: (snapshot.site.omdb?.have ?? 0) * 1030,
      },
    },
    disk: [{ name: 'DrXDesk', free: 120e9, total: 500e9, low: false }],
    meter: meter(),
    backups: { last: state.lastApply, count: state.lastApply ? 1 : 0 },
    release: state.release
      ? { id: state.release.id, status: 'open', createdAt: state.release.createdAt }
      : null,
    lastRelease: state.history[0]
      ? {
          id: state.history[0].id,
          status: state.history[0].status,
          closedAt: state.history[0].closedAt,
        }
      : null,
  };
}
const checks = { tmdb: null, omdb: null };

function overview() {
  const list = summary();
  const count = (s) => state.drafts.filter((d) => d.status === s).length;
  const resume =
    state.drafts.filter((d) => d.status === 'draft').sort((a, b) => b.updatedAt - a.updatedAt)[0] ??
    null;
  const todo = list
    .filter((r) => !r.skip && !r.ids.some((id) => published(id) > 0))
    .reverse()
    .map((r) => ({
      id: r.ids[0],
      title: r.title,
      year: r.year,
      line: r.line,
      poster: posterOf(r.ids[0]),
    }));
  let frames = 0;
  for (const id of Object.keys(snapshot.frames)) frames += published(Number(id));
  return {
    rated: list.filter((r) => !r.skip).length,
    frames,
    drafts: { draft: count('draft'), ready: count('ready'), applied: count('applied') },
    resume,
    todo,
    lastApply: state.lastApply,
  };
}

function search(q, year, page) {
  const words = norm(q).split(' ').filter(Boolean);
  if (!words.length) fail(400, 'Type a title (1 to 120 characters)');
  const hits = snapshot.catalog
    .filter((f) => {
      const t = `${norm(f.title)} ${norm(f.originalTitle)}`;
      return words.every((w) => t.includes(w)) && (!year || f.year === Number(year));
    })
    .sort((a, b) => (b.tmdb?.votes ?? 0) - (a.tmdb?.votes ?? 0));
  const size = 20;
  return {
    page,
    totalPages: Math.max(1, Math.ceil(hits.length / size)),
    totalResults: hits.length,
    results: hits.slice((page - 1) * size, page * size).map((f) => {
      const r = ratedBy(f.id);
      return {
        id: f.id,
        title: f.title,
        originalTitle: f.originalTitle,
        year: f.year,
        poster: f.poster,
        votes: f.tmdb?.votes ?? 0,
        rated: r ? { line: r.line, overall: r.overall } : null,
        frames: published(f.id),
      };
    }),
  };
}

function film(id) {
  const f = catalog.get(id) ?? fail(502, 'The demo knows only the films of its snapshot');
  const r = ratedBy(id);
  const names = new Set(f.directors);
  const sameDirector = summary()
    .filter(
      (x) =>
        !x.skip &&
        !x.ids.includes(id) &&
        (catalog.get(x.ids[0])?.directors ?? []).some((n) => names.has(n)),
    )
    .map((x) => ({
      id: x.ids[0],
      title: x.title,
      year: x.year,
      scores: x.scores,
      overall: x.overall,
    }));
  return {
    film: {
      tmdbId: f.id,
      title: f.title,
      year: f.year,
      imdbId: null,
      poster: f.poster,
      runtime: f.runtime,
      genres: f.genres,
      directors: f.directors.map((name, i) => ({ id: i + 1, name })),
      cast: f.cast,
      omdb: { status: 'cached', ratings: f.omdb },
      tmdbRating: f.tmdb,
      slug: f.slug,
    },
    rated: r
      ? {
          line: r.line,
          title: r.title,
          year: r.year,
          ids: r.ids,
          scores: r.scores,
          overall: r.overall,
          frames: r.ids.reduce((n, x) => n + published(x), 0),
        }
      : null,
    frames: published(id),
    sameDirector,
  };
}

/** Answer one API call the way the local server does. */
export async function call(method, url, body) {
  // As over the network: the handlers get a plain copy, never the page's live objects.
  body = body === undefined ? undefined : JSON.parse(JSON.stringify(body));
  const u = new URL(url, location.href);
  const parts = u.pathname.split('/').filter(Boolean).slice(1); // after "api"
  const [area, a, b] = parts;
  const is = (m, ...shape) =>
    method === m &&
    shape.length === parts.length &&
    shape.every((s, i) => s === '*' || s === parts[i]);
  await sleep(40); // a little latency, so the screens show their loading states
  if (is('GET', 'health')) return health();
  if (is('GET', 'overview')) return overview();
  if (is('GET', 'search'))
    return search(
      u.searchParams.get('q') ?? '',
      u.searchParams.get('year'),
      Number(u.searchParams.get('page') ?? 1),
    );
  if (is('GET', 'films', '*')) return film(Number(a));
  if (is('GET', 'ratings')) return { hash: 'demo', list: summary() };
  if (is('GET', 'drafts')) return { drafts: structuredClone(state.drafts) };
  if (is('POST', 'drafts')) return createDraft(body);
  if (is('POST', 'drafts', 'preview')) return plan(body.ids ?? []);
  if (is('POST', 'drafts', '*')) {
    const d = findDraft(a);
    if (d.status === 'applied') fail(409, 'This draft is already applied');
    Object.assign(d, clean(body, true), { updatedAt: Date.now() });
    if (d.status === 'ready' && !ready(d)) fail(400, 'A ready draft needs all ten scores');
    save();
    return structuredClone(d);
  }
  if (is('POST', 'drafts', '*', 'delete')) {
    const d = findDraft(a);
    if (d.status === 'applied') fail(409, 'Applied drafts stay as history');
    state.drafts = state.drafts.filter((x) => x !== d);
    save();
    return { removed: a };
  }
  if (is('GET', 'backups')) return { last: state.lastApply, files: [] };
  if (is('GET', 'frames')) return { pending: pending(), meter: meter() };
  if (is('POST', 'frames', 'stop')) {
    if (current?.action !== 'encode-frames') fail(409, 'No encode is running');
    stopEncode = true;
    return { stopping: current.id };
  }
  if (area === 'frames') {
    const id = Number(a);
    if (!Number.isInteger(id) || id <= 0) fail(400, 'TMDB id must be a positive integer');
    if (is('GET', 'frames', '*')) return sheet(id);
    if (is('POST', 'frames', '*', 'groups')) {
      try {
        const g = validateGroups(
          body,
          (uploads.get(id) ?? []).map((x) => x.file),
        );
        const doc = { ...g, savedAt: new Date().toISOString() };
        groupsOf.set(id, doc);
        return doc;
      } catch (e) {
        fail(400, e.message);
      }
    }
    if (is('POST', 'frames', '*', 'remove')) {
      const list = uploads.get(id) ?? [];
      const x = list.find((y) => y.file === body.file) ?? fail(404, 'No such upload');
      URL.revokeObjectURL(x.url);
      uploads.set(
        id,
        list.filter((y) => y !== x),
      );
      return { removed: x.file };
    }
  }
  if (is('GET', 'release')) return releaseView();
  if (area === 'release' && method === 'POST') {
    const R = state.release;
    switch (a) {
      case 'start':
        if (current) fail(409, 'Wait for the running job to finish');
        startRelease(body);
        break;
      case 'messages':
        for (const k of ['media', 'rates'])
          if (body[k])
            R.messages[k] = { ...body[k], title: body[k].title.trim(), on: body[k].on !== false };
        break;
      case 'options':
        R.options.fullBuild = body.fullBuild === true;
        R.steps.build.state = R.options.fullBuild ? 'wait' : 'skip';
        break;
      case 'override':
        if (
          String(body.typed ?? '')
            .trim()
            .toLowerCase() !== OVERRIDE_PHRASE
        )
          fail(409, `Type "${OVERRIDE_PHRASE}" to override`);
        R.live.overridden = true;
        R.steps.live = { state: 'done', detail: 'Overridden by the owner (typed confirmation)' };
        break;
      case 'accept-churn':
        R.steps.churn = { ...R.steps.churn, state: 'done', accepted: true };
        break;
      case 'abandon':
        if (current) fail(409, 'Cancel the running step first');
        R.status = 'abandoned';
        R.closedAt = Date.now();
        state.history.unshift(R);
        state.release = null;
        break;
      default:
        fail(404, 'Not found');
    }
    save();
    return releaseView();
  }
  if (is('POST', 'health', 'check')) {
    checks[body.service] = {
      ok: true,
      message: 'Demo: keys are not checked from the browser',
      at: Date.now(),
    };
    return checks[body.service];
  }
  if (is('GET', 'jobs', '*')) return jobs.get(a) ?? fail(404, 'No such job');
  if (is('POST', 'jobs', '*', 'cancel')) {
    if (!current || current.id !== a) fail(409, 'That job is not running');
    controller.abort();
    return { cancelling: a };
  }
  void b;
  fail(404, 'Not found');
}
