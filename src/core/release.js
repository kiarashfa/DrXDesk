// A release: frames out first, then the site, one commit per repository.
//
// Steps, in order (frames steps are skipped when no frames go out, the full build
// unless asked for):
//   pre     both repos on main, clean except this release's files, not behind origin
//   pub     encode what is missing, publish frames into the frame host's working tree
//   mc, mp  commit and push the frame host (buttons)
//   live    the first new frame of each film answers online
//   data    build the site data, OMDb for films still missing it, resolve the ids,
//           fast checks (ratings valid, ids resolve, slugs rebuild, frames listed)
//   churn   only expected files changed, and only the released films in movies.json
//   build   optional full site build
//   rc, rp  commit and push the ratings repo (buttons)
//   deploy  the GitHub Actions run of the pushed commit
//
// State lives in <jobs>/releases/current.json and survives restarts. A step that was
// running when DrXDesk stopped becomes ready again; every step can run again safely
// (publish converges, a commit already made is recognised, pushing is checked first).
// Steps run inside one job at a time; automatic steps follow each other, a button
// step waits for its click. With git writes off (rehearsal), commit and push steps
// are recorded as rehearsed with the exact commands they would run.

import { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { renameWithRetry, writeFileAtomic } from './fsx.js';
import { GitWriteRefused } from './git.js';
import { DESK_ROOT } from './config.js';
import { sharedModules } from './rates.js';
import { publishFrames, PublishError } from '../pipeline/publish.js';
import { fullName } from '../pipeline/settings.js';

export const STEPS = Object.freeze([
  { id: 'pre', repo: 'both', label: 'Preflight' },
  { id: 'pub', repo: 'media', label: 'Publish frames', frames: true },
  { id: 'mc', repo: 'media', label: 'Commit DrXMedia', button: true, frames: true },
  { id: 'mp', repo: 'media', label: 'Push DrXMedia', button: true, frames: true },
  { id: 'live', repo: 'media', label: 'Live check', frames: true },
  { id: 'data', repo: 'rates', label: 'Build data' },
  { id: 'churn', repo: 'rates', label: 'Churn check' },
  { id: 'build', repo: 'rates', label: 'Full site build', optional: true },
  { id: 'rc', repo: 'rates', label: 'Commit DrXRates', button: true },
  { id: 'rp', repo: 'rates', label: 'Push DrXRates', button: true },
  { id: 'deploy', repo: 'rates', label: 'Deploy' },
]);
const BY_ID = new Map(STEPS.map((s) => [s.id, s]));
const FINISHED = new Set(['done', 'skip', 'rehearsed']);

/** Files the ratings repo may change in a release. */
export const RATES_FILES = Object.freeze([
  'data/ratings.json',
  ...['movies', 'credits', 'people', 'collections', 'directors', 'meta', 'stills'].map(
    (n) => `data/generated/${n}.json`,
  ),
]);
const MEDIA_FILES = Object.freeze(['stills.json', 'stills-ledger.jsonl', 'index.html']);
const mediaAllowed = (ids) => [...ids.map((id) => `stills/${id}/`), ...MEDIA_FILES];
const covered = (p, allowed) => allowed.some((a) => (a.endsWith('/') ? p.startsWith(a) : p === a));

export const OVERRIDE_PHRASE = 'push anyway';
export const DEFAULT_TIMINGS = Object.freeze({
  liveInterval: 10_000,
  liveTimeout: 10 * 60_000,
  deployInterval: 15_000,
  deployTimeout: 20 * 60_000,
});
const ENCODE_CLI = path.join(DESK_ROOT, 'src', 'pipeline', 'encode-cli.js');

export class ReleaseError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ReleaseError';
    this.details = details;
  }
}

/** Run the encoder for some films as a child process. */
export async function runEncode(ctx, { encodedDir, uploadsDir, ids, label = 'Encoding' }) {
  let stopped = false;
  let verify = null;
  const r = await ctx.run(
    process.execPath,
    [
      ENCODE_CLI,
      '--encoded',
      encodedDir,
      '--uploads',
      uploadsDir,
      '--ids',
      ids.join(','),
      '--workers',
      '4',
    ],
    {
      cwd: DESK_ROOT,
      timeoutMs: 6 * 60 * 60_000,
      onLine: (_s, line) => {
        const p = line.match(/^progress (\d+)\/(\d+)/);
        if (p) ctx.progress?.({ done: Number(p[1]), total: Number(p[2]), label });
        if (line.startsWith('stopped:')) stopped = true;
        const v = line.match(/^verify: (\d+) intact, (\d+) not encoded, (\d+) damaged/);
        if (v) verify = { ok: Number(v[1]), pending: Number(v[2]), damaged: Number(v[3]) };
      },
    },
  );
  const last = String(r.stdout).trim().split('\n').pop() ?? '';
  return { code: r.code, cancelled: r.cancelled, stopped, verify, last };
}

// ---------------------------------------------------------------------------- store

/** The open release (one at a time) and the finished ones. */
export function createReleaseStore({ dir, now = Date.now }) {
  const file = path.join(dir, 'current.json');
  let current;
  let chain = Promise.resolve();
  const write = (target, obj) => {
    const step = chain.then(() => writeFileAtomic(target, JSON.stringify(obj, null, 2) + '\n'));
    chain = step.catch(() => {});
    return step;
  };
  return {
    /** Load from disk once; a step cut off by a restart becomes ready again. */
    async load() {
      if (current !== undefined) return current;
      await fsp.mkdir(dir, { recursive: true });
      try {
        current = JSON.parse(await fsp.readFile(file, 'utf8'));
      } catch {
        current = null;
      }
      if (current) {
        for (const s of Object.values(current.steps)) {
          if (s.state === 'run') {
            s.state = 'ready';
            s.note = 'DrXDesk stopped while this step was running; run it again.';
          }
        }
      }
      return current;
    },
    get: () => current ?? null,
    async set(R) {
      current = R;
      await write(file, R);
    },
    async save() {
      if (!current) return;
      current.updatedAt = now();
      await write(file, current);
    },
    /** Move the current release to its own file. */
    async close() {
      if (!current) return;
      const R = current;
      R.closedAt = now();
      await write(path.join(dir, `${R.id}.json`), R);
      await chain;
      await fsp.rm(file, { force: true });
      current = null;
    },
    async history(limit = 10) {
      if (!existsSync(dir)) return [];
      const names = (await fsp.readdir(dir))
        .filter((n) => /^r-\d{8}-\d{6}-[0-9a-f]{6}\.json$/.test(n))
        .sort()
        .reverse()
        .slice(0, limit);
      const out = [];
      for (const n of names) {
        try {
          out.push(JSON.parse(await fsp.readFile(path.join(dir, n), 'utf8')));
        } catch {
          // unreadable history entries are skipped
        }
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------------------- helpers

/** Compare two ratings lists row by row (rows keep their place; new rows are appended). */
export function diffRatings(oldRows, newRows) {
  const ids = (r) => (Array.isArray(r.tmdbId) ? r.tmdbId : [r.tmdbId]);
  const out = [];
  const n = Math.max(oldRows.length, newRows.length);
  for (let i = 0; i < n; i++) {
    const a = oldRows[i];
    const b = newRows[i];
    if (!a) out.push({ kind: 'add', line: i + 2, title: b.title, year: b.year, ids: ids(b) });
    else if (!b)
      out.push({ kind: 'remove', line: i + 2, title: a.title, year: a.year, ids: ids(a) });
    else if (JSON.stringify(a) !== JSON.stringify(b)) {
      const rerate = JSON.stringify(a.scores) !== JSON.stringify(b.scores);
      const edit =
        a.title !== b.title ||
        a.year !== b.year ||
        JSON.stringify(a.tmdbId) !== JSON.stringify(b.tmdbId);
      out.push({
        kind: rerate && !edit ? 'rerate' : edit && !rerate ? 'edit' : 'change',
        line: i + 2,
        title: b.title,
        year: b.year,
        ids: ids(b),
        before: edit ? { title: a.title, year: a.year, ids: ids(a) } : undefined,
      });
    }
  }
  return out;
}

const KIND_WORD = {
  add: 'Add',
  rerate: 'Re-rate',
  edit: 'Fix',
  change: 'Change',
  remove: 'Remove',
};
// Commit text must pass the text checks (no long dashes from film titles).
const LONG_DASHES = new RegExp(
  `[${[0x2013, 0x2014, 0x2015].map((c) => String.fromCharCode(c)).join('')}]`,
  'g',
);
const plain = (s) => String(s).replace(LONG_DASHES, '-');

function defaultMessages(R) {
  const media = R.frames.map(
    (f) =>
      `- ${plain(f.title ?? `TMDB ${f.id}`)}${f.year ? ` (${f.year})` : ''}: ${f.count} frame${f.count === 1 ? '' : 's'}`,
  );
  // A film with a ratings change and frames gets one line.
  const framesOf = new Map(R.frames.map((f) => [f.id, f.count]));
  const withFrames = (id) =>
    framesOf.has(id) ? `, ${framesOf.get(id)} frame${framesOf.get(id) === 1 ? '' : 's'}` : '';
  const listed = new Set(R.ratings.changes.map((c) => c.ids[0]));
  const rates = [
    ...R.ratings.changes.map(
      (c) => `- ${KIND_WORD[c.kind]}: ${plain(c.title)} (${c.year})${withFrames(c.ids[0])}`,
    ),
    ...R.frames
      .filter((f) => !listed.has(f.id))
      .map((f) => `- Frames: ${plain(f.title ?? `TMDB ${f.id}`)}${f.year ? ` (${f.year})` : ''}`),
  ];
  return {
    media: { title: 'Add frames', details: media.join('\n'), on: true },
    rates: { title: 'Update ratings', details: rates.join('\n'), on: true },
  };
}
export const messageOf = (m) =>
  m.on && m.details.trim() ? `${m.title.trim()}\n\n${plain(m.details.trim())}` : m.title.trim();

/** owner/repo from a GitHub remote URL. */
export function githubRepo(url) {
  const m = String(url).match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/);
  return m ? { owner: m[1], repo: m[2] } : null;
}

function newId(now) {
  const d = new Date(now);
  const p = (n) => String(n).padStart(2, '0');
  return `r-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${randomBytes(3).toString('hex')}`;
}

/** Records of movies.json that differ, by id. */
function changedRecords(oldText, newText) {
  const index = (text) => {
    const m = new Map();
    if (!text) return m;
    for (const r of JSON.parse(text)) m.set(r.id, JSON.stringify(r));
    return m;
  };
  const a = index(oldText);
  const b = index(newText);
  const out = [];
  for (const [id, s] of b) if (a.get(id) !== s) out.push(id);
  for (const id of a.keys()) if (!b.has(id)) out.push(id);
  return out;
}

const gitCommands = (paths, message) => [
  `git add -- ${paths.join(' ')}`,
  `git commit --only -m "${message.split('\n')[0]}" -- ${paths.join(' ')}`,
];
const PUSH_COMMAND = 'git push origin refs/heads/main:refs/heads/main';

// ---------------------------------------------------------------------------- engine

/**
 * @param {object} deps
 * @param {{ ratesRepo: string, mediaRepo: string, dataDir: string }} deps.config
 * @param {ReturnType<typeof createReleaseStore>} deps.store
 * @param {ReturnType<import('./frames.js').createFrames>} deps.frames
 * @param {{ media: any, rates: any }} deps.git git seams of both repos
 * @param {() => Promise<Map<number, object>>} [deps.catalog]
 * @param {{ list: () => Promise<object[]> }} [deps.drafts] the draft store, to point at
 *   drafts that are saved but not applied yet
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {(ms: number, signal?: AbortSignal) => Promise<void>} [deps.sleep]
 * @param {() => number} [deps.now]
 * @param {Partial<typeof DEFAULT_TIMINGS>} [deps.timings]
 * @param {{ at?: (point: string) => Promise<void>|void }} [deps.hooks] crash tests
 */
export function createRelease({
  config,
  store,
  frames,
  git,
  catalog = async () => new Map(),
  drafts = { list: async () => [] },
  fetchImpl = fetch,
  sleep = (ms, signal) =>
    new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      signal?.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
    }),
  now = Date.now,
  timings = {},
  hooks = {},
}) {
  const T = { ...DEFAULT_TIMINGS, ...timings };
  const encodedDir = path.join(config.mediaRepo, 'encoded');
  const uploadsDir = path.join(config.dataDir, 'uploads');
  const at = async (point) => hooks.at?.(point);

  async function workingRows() {
    const { ratings } = await sharedModules(config.ratesRepo);
    try {
      return ratings.parseRatings(
        await fsp.readFile(path.join(config.ratesRepo, 'data', 'ratings.json'), 'utf8'),
      );
    } catch {
      return [];
    }
  }

  async function ratingsChanges() {
    const { ratings } = await sharedModules(config.ratesRepo);
    const head = await git.rates.showFile('data/ratings.json');
    const work = await fsp.readFile(path.join(config.ratesRepo, 'data', 'ratings.json'), 'utf8');
    if (head === work) return [];
    return diffRatings(head ? ratings.parseRatings(head) : [], ratings.parseRatings(work));
  }

  const idsOf = (x) => (Array.isArray(x) ? x : [x]);
  const rowOf = (rows, id) => rows.find((r) => !r.skip && idsOf(r.tmdbId).includes(id));
  const waitingDrafts = async () =>
    (await drafts.list().catch(() => [])).filter((d) => d.status !== 'applied');

  /**
   * Films with frames that have no row in the working ratings file: the site only
   * shows frames of rated films. Each comes with its waiting draft, if there is one.
   */
  async function unrated(ids) {
    const [rows, waiting] = await Promise.all([workingRows(), waitingDrafts()]);
    return ids
      .filter((id) => !rowOf(rows, id))
      .map((id) => ({ id, draft: waiting.find((d) => idsOf(d.tmdbId).includes(id)) ?? null }));
  }
  const unratedMessage = ({ id, draft }, then) =>
    draft
      ? `${draft.title} (TMDB ${id}) is not in the ratings file yet: its draft is ${draft.status === 'ready' ? 'ready' : 'saved'} but not applied. Apply it in Drafts, then ${then}.`
      : `TMDB ${id} is not rated, so the site cannot show its frames. Rate it first, then ${then}.`;

  /** What could go out now: ratings changes and films with dropped frames. */
  async function candidates() {
    const [changes, pending, cat, rows, waiting] = await Promise.all([
      ratingsChanges(),
      frames.pending(),
      catalog(),
      workingRows(),
      waitingDrafts(),
    ]);
    // Titles: the site catalog, else the ratings row (a new film is not in the catalog
    // yet), else its waiting draft.
    const draftOf = (id) => waiting.find((d) => idsOf(d.tmdbId).includes(id));
    return {
      ratings: changes,
      frames: pending.map((p) => ({
        ...p,
        title: cat.get(p.id)?.title ?? rowOf(rows, p.id)?.title ?? draftOf(p.id)?.title ?? null,
        year: cat.get(p.id)?.year ?? rowOf(rows, p.id)?.year ?? draftOf(p.id)?.year ?? null,
        rated: !!rowOf(rows, p.id),
      })),
      // Drafts not applied yet do not go out; the page says so.
      unapplied: waiting.map((d) => ({
        id: d.id,
        kind: d.kind,
        status: d.status,
        title: d.title,
        year: d.year,
        tmdbId: d.tmdbId,
      })),
    };
  }

  async function start({ frames: ids = [], fullBuild = false } = {}) {
    await store.load();
    if (store.get())
      throw new ReleaseError('A release is already open. Finish or abandon it first.');
    const c = await candidates();
    const pick = c.frames.filter((f) => ids.includes(f.id));
    if (pick.length !== new Set(ids).size)
      throw new ReleaseError('Some chosen films have no dropped frames');
    if (!pick.length && !c.ratings.length)
      throw new ReleaseError('Nothing to release: no ratings changes and no frames chosen.');
    const missing = await unrated(pick.map((f) => f.id));
    if (missing.length)
      throw new ReleaseError(missing.map((m) => unratedMessage(m, 'start the release')).join(' '));
    const R = {
      id: newId(now()),
      status: 'open',
      createdAt: now(),
      options: { fullBuild: !!fullBuild },
      ratings: { changes: c.ratings },
      frames: pick.map((f) => ({ id: f.id, title: f.title, year: f.year, count: f.files })),
      steps: {},
      repos: { media: {}, rates: {} },
      live: { overridden: false },
      films: {},
    };
    for (const s of STEPS) {
      const skip = (s.frames && !pick.length) || (s.optional && !R.options.fullBuild);
      R.steps[s.id] = { state: skip ? 'skip' : 'wait' };
    }
    R.steps.pre.state = 'ready';
    R.messages = defaultMessages(R);
    await store.set(R);
    return R;
  }

  function current() {
    const R = store.get();
    if (!R || R.status !== 'open') throw new ReleaseError('No release is open');
    return R;
  }

  /** The first step that is not finished, made ready when its turn has come. */
  function nextStep(R) {
    for (const s of STEPS) {
      const st = R.steps[s.id];
      if (FINISHED.has(st.state)) continue;
      if (st.state === 'wait') st.state = 'ready';
      return s.id;
    }
    return null;
  }

  // ------------------------------------------------------------------ steps

  /** null when the working ratings file parses and validates, else the first problem. */
  async function ratingsProblem() {
    const { ratings } = await sharedModules(config.ratesRepo);
    try {
      const work = await fsp.readFile(path.join(config.ratesRepo, 'data', 'ratings.json'), 'utf8');
      const v = ratings.validateRatings(ratings.parseRatings(work));
      return v.length
        ? `The ratings file does not validate: line ${v[0].line}, ${v[0].message}`
        : null;
    } catch (e) {
      return `The ratings file cannot be read: ${e.message}`;
    }
  }

  async function pre(R, ctx) {
    const problems = [];
    const check = async (name, g, allowedDirty, involved) => {
      if (!involved) return;
      const st = await g.status();
      if (st.branch !== 'main') problems.push(`${name} is on branch "${st.branch}", not main.`);
      ctx.log(`${name}: fetching origin/main`);
      await g.fetch('origin', 'main');
      const { ahead, behind } = await g.aheadBehind('HEAD', 'origin/main');
      if (behind) problems.push(`${name} is ${behind} commit(s) behind origin/main. Pull first.`);
      if (ahead)
        problems.push(
          `${name} has ${ahead} local commit(s) that are not pushed; a release push would carry them. Push or undo them first.`,
        );
      const dirty = st.entries.map((e) => e.path).filter((p) => !allowedDirty(p));
      if (dirty.length) {
        problems.push(
          `${name} has changes this release does not make: ${dirty.slice(0, 6).join(', ')}${dirty.length > 6 ? ` and ${dirty.length - 6} more` : ''}. Commit, stash or discard them first; a release never includes them.`,
        );
      }
      const key = name === 'DrXMedia' ? 'media' : 'rates';
      R.repos[key].base = await g.revParse('HEAD');
    };
    // The frame host must be fully clean: a release commits its index as a whole.
    await check('DrXMedia', git.media, () => false, R.frames.length > 0);
    await check('DrXRates', git.rates, (p) => RATES_FILES.includes(p), true);
    const bad = await ratingsProblem();
    if (bad) problems.push(bad);
    for (const m of await unrated(R.frames.map((f) => f.id)))
      problems.push(unratedMessage(m, 'run this step again'));
    if (problems.length) throw new ReleaseError('Preflight refused', { problems });
    return { state: 'done', detail: 'On main, clean except this release, not behind origin/main' };
  }

  async function pub(R, ctx) {
    const ids = R.frames.map((f) => f.id);
    const sources = new Map();
    for (const id of ids) sources.set(id, await frames.sources(id));
    const enc = await runEncode(ctx, { encodedDir, uploadsDir, ids });
    if (enc.cancelled) throw new ReleaseError('Cancelled');
    if (enc.code !== 0 || enc.stopped || enc.verify?.damaged || enc.verify?.pending) {
      throw new ReleaseError(`Encoding did not finish: ${enc.last}`);
    }
    let res;
    try {
      res = await publishFrames({
        mediaDir: config.mediaRepo,
        encodedDir,
        films: ids.map((id) => ({ id, sources: sources.get(id) })),
      });
    } catch (e) {
      if (e instanceof PublishError) throw new ReleaseError(e.message, { problems: e.problems });
      throw e;
    }
    for (const f of res.films) {
      const added = f.frames.filter((x) => x.state !== 'published').map((x) => x.frame);
      const film = R.frames.find((x) => x.id === f.id);
      // A rerun after a crash finds the frames already numbered: keep the first answer.
      film.firstNew ??= added.length ? Math.min(...added) : null;
      film.frameNumbers ??= added;
      film.count = Math.max(film.count, added.length);
    }
    R.repos.media.publish = {
      copies: res.copies.length,
      bytes: res.bytes,
      ledgerAdded: res.ledgerAdded,
      notes: res.notes,
    };
    const meter = await frames.meter().catch(() => null);
    R.repos.media.meter = meter && { share: meter.share, stills: meter.stills, pack: meter.pack };
    const n = R.frames.reduce((s, f) => s + (f.frameNumbers?.length ?? 0), 0);
    return {
      state: 'done',
      detail: `${n} frames, ${res.copies.length} files, ${(res.bytes / 1e6).toFixed(1)} MB, ledger +${res.ledgerAdded}`,
    };
  }

  /** Commit the files of this release that changed, or recognise the commit already made. */
  async function commitStep(R, key, name, allowed, ctx) {
    const g = git[key];
    const msg = messageOf(R.messages[key]);
    const st = await g.status();
    const paths = st.entries.map((e) => e.path).filter((p) => covered(p, allowed));
    if (!paths.length) {
      const head = await g.revParse('HEAD');
      const last = await g.lastCommit();
      if (head !== R.repos[key].base && last.subject === msg.split('\n')[0]) {
        R.repos[key].commit = head;
        return { state: 'done', detail: `Committed ${head.slice(0, 7)}` };
      }
      throw new ReleaseError(`${name} has nothing to commit for this release`);
    }
    R.repos[key].paths = paths;
    try {
      ctx.log(`${name}: staging ${paths.length} file(s)`);
      await g.add(paths, { allowed });
      await at(`${key}-after-add`);
      await g.commit(msg, paths, { allowed });
    } catch (e) {
      if (e instanceof GitWriteRefused && /disabled/.test(e.message)) {
        return {
          state: 'rehearsed',
          detail: `Rehearsal: git writes are off. Would run: ${gitCommands(paths, msg).join('; ')}`,
          commands: gitCommands(paths, msg),
        };
      }
      throw e;
    }
    await at(`${key}-after-commit`);
    R.repos[key].commit = await g.revParse('HEAD');
    return {
      state: 'done',
      detail: `Committed ${R.repos[key].commit.slice(0, 7)}: ${paths.length} file(s)`,
    };
  }

  async function pushStep(R, key, name, ctx) {
    const g = git[key];
    if (R.steps[key === 'media' ? 'mc' : 'rc'].state === 'rehearsed') {
      return {
        state: 'rehearsed',
        detail: `Rehearsal: would run ${PUSH_COMMAND}`,
        commands: [PUSH_COMMAND],
      };
    }
    // Already pushed (a rerun after a crash)?
    await g.fetch('origin', 'main');
    const before = await g.aheadBehind('HEAD', 'origin/main');
    if (before.behind)
      throw new ReleaseError(`${name} is behind origin/main now; pull, then push by hand`);
    if (before.ahead) {
      ctx.log(`${name}: pushing`);
      try {
        await g.push('origin', 'main');
      } catch (e) {
        if (e instanceof GitWriteRefused && /disabled/.test(e.message)) {
          return {
            state: 'rehearsed',
            detail: `Rehearsal: would run ${PUSH_COMMAND}`,
            commands: [PUSH_COMMAND],
          };
        }
        throw e;
      }
      await at(`${key}-after-push`);
    }
    R.repos[key].pushed = await g.revParse('HEAD');
    return { state: 'done', detail: `Pushed ${R.repos[key].pushed.slice(0, 7)} to origin/main` };
  }

  async function stillsSite() {
    const mod = await import(
      pathToFileURL(path.join(config.ratesRepo, 'shared', 'stills.mjs')).href
    );
    return mod.STILLS_SITE.endsWith('/') ? mod.STILLS_SITE : `${mod.STILLS_SITE}/`;
  }

  async function live(R, ctx) {
    if (R.steps.mp.state === 'rehearsed') {
      return {
        state: 'rehearsed',
        detail: 'Rehearsal: nothing was pushed, so nothing to check online',
      };
    }
    const base = await stillsSite();
    const urls = R.frames
      .filter((f) => f.firstNew)
      .map((f) => `${base}stills/${f.id}/${fullName(f.firstNew)}`);
    const waiting = new Set(urls);
    const end = now() + T.liveTimeout;
    while (waiting.size) {
      for (const u of [...waiting]) {
        try {
          const r = await fetchImpl(u, { method: 'HEAD', cache: 'no-store', signal: ctx.signal });
          if (r.status === 200) {
            waiting.delete(u);
            ctx.log(`online: ${u}`);
          }
        } catch {
          // offline or not yet there: try again
        }
      }
      if (!waiting.size) break;
      const left = end - now();
      if (left <= 0 || ctx.signal?.aborted) break;
      ctx.progress?.({
        done: urls.length - waiting.size,
        total: urls.length,
        label: `Waiting for the frames to be online, ${Math.ceil(left / 1000)} s left`,
      });
      await sleep(Math.min(T.liveInterval, left), ctx.signal);
    }
    if (ctx.signal?.aborted) throw new ReleaseError('Cancelled');
    if (waiting.size) {
      throw new ReleaseError(
        `Not online yet: ${[...waiting].join(', ')}. GitHub Pages can take a few minutes; check again, or override with the typed confirmation.`,
      );
    }
    return { state: 'done', detail: `${urls.length} new frame(s) answer online` };
  }

  /** Run one of the ratings repo's scripts with node. */
  async function script(ctx, rel, args = [], timeoutMs = 30 * 60_000) {
    const r = await ctx.run(
      process.execPath,
      [path.join(config.ratesRepo, ...rel.split('/')), ...args],
      {
        cwd: config.ratesRepo,
        timeoutMs,
      },
    );
    if (r.cancelled) throw new ReleaseError('Cancelled');
    return r;
  }

  const releaseIds = (R) => [
    ...new Set([
      ...R.ratings.changes.filter((c) => c.kind !== 'remove').map((c) => c.ids[0]),
      ...R.frames.map((f) => f.id),
    ]),
  ];

  async function resolveIds(ctx, ids) {
    const r = await script(ctx, 'scripts/desk/resolve.mjs', ['--ids', ids.join(',')], 120_000);
    let out;
    try {
      out = JSON.parse(String(r.stdout).trim().split('\n').pop());
    } catch {
      throw new ReleaseError('The resolve tool did not answer with JSON');
    }
    if (out.error) throw new ReleaseError(out.error);
    return out.films;
  }

  /**
   * The ratings file may have changed since the release opened (a draft applied to
   * fix a refusal): take its changes and titles again, and the default commit texts
   * unless the owner edited them.
   */
  async function refreshRatings(R) {
    const [changes, rows] = await Promise.all([ratingsChanges(), workingRows()]);
    R.ratings.changes = changes;
    for (const f of R.frames) {
      const row = rowOf(rows, f.id);
      if (row && !f.title) Object.assign(f, { title: row.title, year: row.year });
    }
    if (!R.messagesEdited) R.messages = defaultMessages(R);
  }

  async function data(R, ctx) {
    await refreshRatings(R);
    const notRated = await unrated(R.frames.map((f) => f.id));
    if (notRated.length) {
      throw new ReleaseError('The site cannot show these frames yet', {
        problems: notRated.map((m) => unratedMessage(m, 'run this step again')),
      });
    }
    ctx.log('Building the site data');
    let r = await script(ctx, 'scripts/build-data.mjs');
    if (r.code !== 0) throw new ReleaseError('Building the data failed; see the log');
    const ids = releaseIds(R);
    let films = ids.length ? await resolveIds(ctx, ids) : [];
    // OMDb only for released films still without it (rated films come first in the
    // batch's queue, so a new film is first in line); a quota stop does not block.
    const missing = films.filter((f) => f.found && !f.omdb);
    let omdb = 'cached';
    if (missing.length) {
      ctx.log(`OMDb for ${missing.length} film(s)`);
      r = await script(
        ctx,
        'scripts/fetch-omdb-batch.mjs',
        ['--limit', String(missing.length)],
        10 * 60_000,
      );
      const fetched = Number(String(r.stdout).match(/Fetched this run: (\d+)/)?.[1] ?? 0);
      omdb = /daily limit/i.test(r.stdout) ? 'limit' : fetched ? 'fetched' : 'none';
      if (fetched) {
        ctx.log('Building the site data again with the new OMDb answers');
        r = await script(ctx, 'scripts/build-data.mjs');
        if (r.code !== 0) throw new ReleaseError('Building the data failed; see the log');
        films = await resolveIds(ctx, ids);
      }
    }
    // Fast checks.
    const { slug } = await sharedModules(config.ratesRepo);
    const problems = [];
    const bad = await ratingsProblem();
    if (bad) problems.push(bad);
    for (const f of films) {
      if (!f.found) problems.push(`TMDB ${f.id} is not in the generated data`);
      else if (slug.movieSlug(f.title, f.year, f.id) !== f.slug)
        problems.push(`${f.title}: the page address does not rebuild (${f.slug})`);
      R.films[f.id] = {
        slug: f.slug ?? null,
        omdb: f.found ? (f.omdb ? 'yes' : omdb === 'limit' ? 'limit' : 'missing') : null,
        title: f.title ?? null,
        year: f.year ?? null,
      };
    }
    if (R.frames.length) {
      const gen = JSON.parse(
        await fsp.readFile(path.join(config.ratesRepo, 'data', 'generated', 'stills.json'), 'utf8'),
      );
      for (const f of R.frames) {
        const listed = new Set((gen.films?.[String(f.id)]?.frames ?? []).map((r) => r[0]));
        if ((f.frameNumbers ?? []).some((n) => !listed.has(n)))
          problems.push(`${f.title ?? f.id}: the site data does not list the new frames`);
      }
    }
    if (problems.length) throw new ReleaseError('Fast checks failed', { problems });
    return {
      state: 'done',
      detail: `Data built; ${films.length} film(s) resolve${omdb === 'limit' ? '; OMDb daily limit reached (pages do not depend on it)' : ''}`,
    };
  }

  async function churn(R) {
    const st = await git.rates.status();
    const changed = st.entries.map((e) => e.path);
    const unexpected = changed.filter((p) => !RATES_FILES.includes(p));
    const expected = new Set(releaseIds(R));
    const warnings = [];
    if (unexpected.length) {
      warnings.push(
        `Changed but not part of a release (they stay out of the commit): ${unexpected.join(', ')}`,
      );
    }
    if (changed.includes('data/generated/movies.json')) {
      const [head, work] = await Promise.all([
        git.rates.showFile('data/generated/movies.json'),
        fsp.readFile(path.join(config.ratesRepo, 'data', 'generated', 'movies.json'), 'utf8'),
      ]);
      const ids = changedRecords(head, work);
      const others = ids.filter((id) => !expected.has(id));
      R.repos.rates.moviesChanged = { total: ids.length, others: others.length };
      if (others.length) {
        warnings.push(
          `movies.json changed for ${ids.length} film(s); ${others.length} of them are not in this release (for example TMDB ${others.slice(0, 5).join(', ')}).`,
        );
      }
    }
    R.repos.rates.changed = changed.filter((p) => RATES_FILES.includes(p));
    if (warnings.length)
      return { state: 'warn', detail: 'Look at these before committing', warnings };
    return {
      state: 'done',
      detail: `Only expected files changed: ${R.repos.rates.changed.length}`,
    };
  }

  async function build(R, ctx) {
    const astro = path.join(config.ratesRepo, 'node_modules', 'astro', 'bin', 'astro.mjs');
    if (!existsSync(astro)) throw new ReleaseError('Astro is not installed in DrXRates (npm ci)');
    const r = await ctx.run(process.execPath, [astro, 'build'], {
      cwd: config.ratesRepo,
      timeoutMs: 30 * 60_000,
    });
    if (r.cancelled) throw new ReleaseError('Cancelled');
    if (r.code !== 0) throw new ReleaseError('The site build failed; see the log');
    return { state: 'done', detail: 'The site builds' };
  }

  async function deploy(R, ctx) {
    if (R.steps.rp.state === 'rehearsed')
      return { state: 'rehearsed', detail: 'Rehearsal: nothing was pushed, so no deploy' };
    const gh = githubRepo(await git.rates.remoteUrl('origin'));
    // A remote that is not on GitHub (a local rehearsal remote) has no deploy to watch.
    if (!gh)
      return {
        state: 'done',
        detail: 'The origin is not on GitHub, so there is no deploy to watch',
      };
    const sha = R.repos.rates.pushed;
    const api = `https://api.github.com/repos/${gh.owner}/${gh.repo}/actions/runs?head_sha=${sha}&per_page=5`;
    const page = `https://github.com/${gh.owner}/${gh.repo}/actions`;
    const end = now() + T.deployTimeout;
    let run = null;
    while (now() < end && !ctx.signal?.aborted) {
      const r = await fetchImpl(api, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'DrXDesk' },
        signal: ctx.signal,
      }).catch(() => null);
      let wait = T.deployInterval;
      if (r?.ok) {
        const body = await r.json();
        run = body.workflow_runs?.[0] ?? null;
        if (run?.status === 'completed') break;
        ctx.progress?.({
          done: 0,
          total: 1,
          label: run ? `Deploy ${run.status}` : 'Waiting for the deploy to start',
        });
      } else if (r && (r.status === 403 || r.status === 429)) {
        // Rate limited: wait for the reset (GitHub allows 60 requests an hour without a token).
        const reset = Number(r.headers.get('x-ratelimit-reset') ?? 0) * 1000;
        wait = Math.max(T.deployInterval, Math.min(reset - now(), end - now()));
        ctx.log('GitHub rate limit reached; waiting');
      }
      await sleep(Math.max(0, Math.min(wait, end - now())), ctx.signal);
    }
    if (ctx.signal?.aborted) throw new ReleaseError('Cancelled');
    R.repos.rates.run = run && {
      url: run.html_url,
      status: run.status,
      conclusion: run.conclusion ?? null,
    };
    if (!run || run.status !== 'completed') {
      throw new ReleaseError(
        `The deploy has not finished yet. Check it on GitHub: ${run?.html_url ?? page}`,
      );
    }
    if (run.conclusion !== 'success') {
      throw new ReleaseError(`The deploy ended with "${run.conclusion}". See ${run.html_url}`);
    }
    return { state: 'done', detail: `Deployed: ${run.html_url}` };
  }

  const RUN = {
    pre,
    pub,
    mc: (R, ctx) =>
      commitStep(R, 'media', 'DrXMedia', mediaAllowed(R.frames.map((f) => f.id)), ctx),
    mp: (R, ctx) => pushStep(R, 'media', 'DrXMedia', ctx),
    live,
    data,
    churn,
    build,
    rc: (R, ctx) => commitStep(R, 'rates', 'DrXRates', [...RATES_FILES], ctx),
    rp: (R, ctx) => {
      const ok = ['done', 'skip', 'rehearsed'].includes(R.steps.live.state) || R.live.overridden;
      if (!ok) throw new ReleaseError('The new frames are not online yet; DrXRates waits');
      return pushStep(R, 'rates', 'DrXRates', ctx);
    },
    deploy,
  };

  /**
   * The job body: run steps from the first unfinished one. Automatic steps follow each
   * other; a button step runs only when `step` names it (the click), then the run goes
   * on until the next button step.
   */
  async function run(ctx, { step: clicked } = {}) {
    await store.load();
    const R = current();
    let id = nextStep(R);
    let ran = 0;
    while (id) {
      const def = BY_ID.get(id);
      const st = R.steps[id];
      if (st.state === 'warn') break; // churn warnings wait for the owner
      if (def.button && clicked !== id) break;
      clicked = null;
      R.steps[id] = { state: 'run', startedAt: now() };
      await store.save();
      let out;
      try {
        out = await RUN[id](R, ctx);
      } catch (e) {
        const cancelled = ctx.signal?.aborted;
        R.steps[id] = {
          state: cancelled ? 'ready' : 'failed',
          error: e.message,
          problems: e.details?.problems,
          endedAt: now(),
        };
        await store.save();
        return { ok: false, step: id, error: e.message, problems: e.details?.problems };
      }
      R.steps[id] = { ...out, startedAt: R.steps[id].startedAt, endedAt: now() };
      ran++;
      await store.save();
      if (ctx.signal?.aborted) break;
      id = nextStep(R);
      await store.save();
    }
    if (!id) await finish(R);
    return { ok: true, ran, next: id, status: R.status };
  }

  /** All steps finished: keep the dropped files of the released films apart, close. */
  async function finish(R) {
    R.status = 'done';
    const rehearsal = Object.values(R.steps).some((s) => s.state === 'rehearsed');
    if (!rehearsal) {
      for (const f of R.frames) {
        const from = path.join(uploadsDir, String(f.id));
        const to = path.join(config.dataDir, 'released', R.id, String(f.id));
        if (existsSync(from)) {
          await fsp.mkdir(path.dirname(to), { recursive: true });
          await renameWithRetry(from, to);
        }
      }
      // Applied drafts of these films have now gone out.
      const ids = R.ratings.changes.filter((c) => c.kind !== 'remove').map((c) => c.ids[0]);
      if (ids.length) await drafts.markReleased?.(ids, R.id).catch(() => 0);
    }
    await store.close();
  }

  // ------------------------------------------------------------------ owner actions

  async function update(fn) {
    await store.load();
    const R = current();
    fn(R);
    await store.save();
    return R;
  }

  return {
    candidates,
    start,
    run,
    current: async () => (await store.load()) ?? null,
    history: (n) => store.history(n),
    nextStep: (R) => nextStep(structuredClone(R)),
    setMessages: (m) =>
      update((R) => {
        for (const key of ['media', 'rates']) {
          if (!m?.[key]) continue;
          const { title, details, on } = m[key];
          if (typeof title !== 'string' || !title.trim() || title.length > 72)
            throw new ReleaseError('A commit title is 1 to 72 characters');
          if (typeof details !== 'string' || details.length > 6000)
            throw new ReleaseError('Details are at most 6000 characters');
          R.messages[key] = { title: title.trim(), details, on: on !== false };
          R.messagesEdited = true;
        }
      }),
    setOptions: ({ fullBuild }) =>
      update((R) => {
        const st = R.steps.build;
        if (!['wait', 'skip', 'ready'].includes(st.state))
          throw new ReleaseError('The build step has already run');
        R.options.fullBuild = !!fullBuild;
        st.state = fullBuild ? 'wait' : 'skip';
      }),
    /** Typed confirmation to go on although the new frames are not online yet. */
    override: (typed) =>
      update((R) => {
        if (
          String(typed ?? '')
            .trim()
            .toLowerCase() !== OVERRIDE_PHRASE
        )
          throw new ReleaseError(`Type "${OVERRIDE_PHRASE}" to override`);
        if (!['failed', 'ready'].includes(R.steps.live.state))
          throw new ReleaseError('The live check is not waiting');
        R.live.overridden = true;
        R.steps.live = {
          state: 'done',
          detail: 'Overridden by the owner (typed confirmation)',
          overridden: true,
        };
      }),
    acceptChurn: () =>
      update((R) => {
        if (R.steps.churn.state !== 'warn') throw new ReleaseError('No churn warnings to accept');
        R.steps.churn = { ...R.steps.churn, state: 'done', accepted: true };
      }),
    /** Close an open release without finishing it. */
    async abandon() {
      await store.load();
      const R = current();
      R.status = 'abandoned';
      await store.close();
      return R;
    },
  };
}

export const stepLabel = (id) => BY_ID.get(id)?.label ?? id;
