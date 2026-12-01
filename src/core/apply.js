// Applying drafts to the ratings file, and undoing the last apply.
//
// planApply works out the new rows without touching anything: it guards against
// duplicates, refuses a re-rate or edit whose row changed since the draft was made,
// and refuses to move a film to another TMDB id while it has published frames.
//
// applyDrafts then: removes temp files left by an interrupted run, checks the file is
// what the caller saw (by hash), backs the file up, writes the new text to a temp file
// in the same folder, renames it over the original, reads it back and verifies every
// row, records the apply for undo and marks the drafts applied. A change that is
// already in the file counts as done, so rerunning after a crash at any point
// converges instead of applying twice.

import { randomBytes } from 'node:crypto';
import { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import { renameWithRetry, writeFileAtomic } from './fsx.js';
import { ratingsFile, readRatings, sharedModules, sha256 } from './rates.js';

export class ApplyError extends Error {
  /**
   * @param {'changed'|'blocked'|'nothing'|'verify'|'empty'} code
   * @param {string} message
   * @param {object} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export const MAX_BACKUPS = 50;
const TEMP_RE = /^\.ratings\.json\.[0-9a-f]{12}\.tmp$/;
const backupDir = (deskDataDir) => path.join(deskDataDir, 'backups', 'ratings');
const lastApplyFile = (deskDataDir) => path.join(backupDir(deskDataDir), 'last-apply.json');

function localDate(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function stamp(ms) {
  return `${localDate(ms).replace(/-/g, '')}-${new Date(ms).toTimeString().slice(0, 8).replace(/:/g, '')}`;
}

/**
 * Work out the new rows for some drafts. Pure: reads nothing, writes nothing.
 * @param {object} p
 * @param {any} p.ratings the shared ratings module
 * @param {object[]} p.rows current rows
 * @param {string} p.hash hash of the current file
 * @param {object[]} p.drafts in apply order
 * @param {Map<number, number>} p.frames published frame count per TMDB id
 */
export function planApply({ ratings, rows, hash, drafts, frames }) {
  const next = rows.map((r) => ({ ...r }));
  const changes = [];
  const blocked = [];
  const noops = [];
  const changedSinceDraft = [];
  const idsOf = (r) => ratings.rowIds(r);
  const canon = (r) =>
    JSON.stringify(ratings.ROW_KEYS.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]));
  const same = (a, b) => canon(a) === canon(b);
  const sameScores = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const line = (i) => ratings.lineOfRow(i);
  const findId = (id, except = -1) =>
    next.findIndex((r, i) => i !== except && !r.skip && idsOf(r).includes(id));
  const describe = (i) => `line ${line(i)}: ${next[i].title} (${next[i].year})`;
  const block = (d, reason, message, extra = {}) =>
    blocked.push({ draftId: d.id, reason, message, ...extra });

  for (const d of drafts) {
    if (d.base?.hash && d.base.hash !== hash) changedSinceDraft.push(d.id);
    if (!d.scores.every((v) => Number.isInteger(v))) {
      block(d, 'incomplete', `${d.title}: not all ten parts are scored`);
      continue;
    }
    const dIds = Array.isArray(d.tmdbId) ? d.tmdbId : [d.tmdbId];

    if (d.kind === 'add') {
      const at = next.findIndex((r) => !r.skip && idsOf(r).some((x) => dIds.includes(x)));
      if (at >= 0) {
        const r = next[at];
        if (r.title === d.title && r.year === d.year && sameScores(r.scores, d.scores))
          noops.push(d.id);
        else block(d, 'duplicate', `Already rated on ${describe(at)}`, { line: line(at) });
        continue;
      }
      const ty = next.findIndex(
        (r) => !r.skip && r.title.toLowerCase() === d.title.toLowerCase() && r.year === d.year,
      );
      if (ty >= 0) {
        block(d, 'duplicate', `Same title and year as ${describe(ty)}`, { line: line(ty) });
        continue;
      }
      const row = {
        title: d.title,
        year: d.year,
        tmdbId: d.tmdbId,
        scores: d.scores,
        ratedAt: localDate(d.createdAt),
      };
      next.push(row);
      changes.push({
        draftId: d.id,
        kind: 'add',
        line: line(next.length - 1),
        before: null,
        after: row,
      });
      continue;
    }

    const baseRow = d.base?.row;
    if (!baseRow) {
      block(d, 'missing', `${d.title}: the draft does not say which row it changes`);
      continue;
    }
    const oldIds = idsOf(baseRow);
    let i = findId(oldIds[0]);

    if (d.kind === 'rerate') {
      if (i < 0) {
        block(d, 'missing', `${d.title}: its row is no longer in the file`);
        continue;
      }
      if (sameScores(next[i].scores, d.scores)) {
        noops.push(d.id);
        continue;
      }
      if (!same(next[i], baseRow)) {
        block(
          d,
          'changed',
          `${describe(i)} changed since this draft was made; open the draft again`,
          { line: line(i) },
        );
        continue;
      }
      const before = next[i];
      next[i] = { ...before, scores: d.scores };
      changes.push({ draftId: d.id, kind: 'rerate', line: line(i), before, after: next[i] });
      continue;
    }

    // edit: title, year, or the TMDB id
    const want = { ...baseRow, title: d.title, year: d.year, tmdbId: d.tmdbId };
    if (i < 0) {
      const moved = findId(dIds[0]);
      if (
        moved >= 0 &&
        same(next[moved], { ...next[moved], title: d.title, year: d.year, tmdbId: d.tmdbId })
      )
        noops.push(d.id);
      else block(d, 'missing', `${d.title}: its row is no longer in the file`);
      continue;
    }
    if (same(next[i], { ...next[i], title: d.title, year: d.year, tmdbId: d.tmdbId })) {
      noops.push(d.id);
      continue;
    }
    if (!same(next[i], baseRow)) {
      block(
        d,
        'changed',
        `${describe(i)} changed since this draft was made; open the draft again`,
        { line: line(i) },
      );
      continue;
    }
    const idChange = JSON.stringify(oldIds) !== JSON.stringify(dIds);
    if (idChange) {
      const withFrames = oldIds.filter((id) => (frames.get(id) ?? 0) > 0);
      if (withFrames.length) {
        block(
          d,
          'frames',
          `${d.title} has published frames under TMDB ${withFrames.join(', ')}; frames are never renamed, so the id cannot change`,
        );
        continue;
      }
      const clash = dIds.map((id) => findId(id, i)).find((j) => j >= 0);
      if (clash !== undefined) {
        block(d, 'duplicate', `TMDB ${dIds.join(', ')} is already used on ${describe(clash)}`, {
          line: line(clash),
        });
        continue;
      }
    }
    const ty = next.findIndex(
      (r, j) =>
        j !== i && !r.skip && r.title.toLowerCase() === d.title.toLowerCase() && r.year === d.year,
    );
    if (ty >= 0) {
      block(d, 'duplicate', `Same title and year as ${describe(ty)}`, { line: line(ty) });
      continue;
    }
    const before = next[i];
    next[i] = { ...before, title: want.title, year: want.year, tmdbId: want.tmdbId };
    changes.push({ draftId: d.id, kind: 'edit', line: line(i), before, after: next[i], idChange });
  }

  const problems = ratings.validateRatings(next);
  if (problems.length) {
    blocked.push({
      draftId: null,
      reason: 'invalid',
      message: `The result would not be valid: line ${problems[0].line}: ${problems[0].message}`,
    });
  }
  return { rows: next, changes, blocked, noops, changedSinceDraft };
}

/** Remove temp files an interrupted write left next to the ratings file. */
async function cleanTemps(ratesRepo) {
  const dir = path.dirname(ratingsFile(ratesRepo));
  for (const name of await fsp.readdir(dir)) {
    if (TEMP_RE.test(name)) await fsp.rm(path.join(dir, name), { force: true });
  }
}

async function pruneBackups(deskDataDir, keep) {
  const dir = backupDir(deskDataDir);
  const files = (await fsp.readdir(dir))
    .filter((f) => /^\d{8}-\d{6}-[0-9a-f]{6}\.json$/.test(f))
    .sort();
  for (const f of files.slice(0, Math.max(0, files.length - MAX_BACKUPS))) {
    if (f !== keep) await fsp.rm(path.join(dir, f), { force: true });
  }
}

/**
 * Preview: the plan for some drafts against the current file.
 * @param {object} p
 * @param {string} p.ratesRepo
 * @param {object[]} p.drafts
 * @param {Map<number, number>} p.frames
 */
export async function previewApply({ ratesRepo, drafts, frames }) {
  const { ratings } = await sharedModules(ratesRepo);
  const { rows, hash, problems } = await readRatings(ratesRepo);
  if (problems.length)
    throw new ApplyError(
      'blocked',
      `ratings.json has problems: line ${problems[0].line}: ${problems[0].message}`,
    );
  const plan = planApply({ ratings, rows, hash, drafts, frames });
  return {
    hash,
    changes: plan.changes,
    blocked: plan.blocked,
    noops: plan.noops,
    changedSinceDraft: plan.changedSinceDraft,
  };
}

/**
 * Apply drafts to the ratings file.
 * @param {object} p
 * @param {string} p.ratesRepo
 * @param {string} p.deskDataDir
 * @param {ReturnType<import('./drafts.js').createDraftStore>} p.store
 * @param {string[]} p.ids draft ids, in apply order
 * @param {string} [p.expectHash] hash the caller previewed against
 * @param {boolean} [p.force] go ahead although the file changed since the drafts were made
 * @param {Map<number, number>} p.frames
 * @param {{ at?: (step: string) => (void|Promise<void>) }} [p.hooks] test hook between steps
 * @param {(line: string) => void} [p.log]
 * @param {() => number} [p.now]
 */
export async function applyDrafts({
  ratesRepo,
  deskDataDir,
  store,
  ids,
  expectHash,
  force = false,
  frames,
  hooks = {},
  log = () => {},
  now = Date.now,
}) {
  const at = async (step) => hooks.at && (await hooks.at(step));
  const { ratings } = await sharedModules(ratesRepo);
  const file = ratingsFile(ratesRepo);
  await cleanTemps(ratesRepo);

  const all = await store.list();
  const drafts = ids.map((id) => all.find((d) => d.id === id));
  if (drafts.some((d) => !d)) throw new ApplyError('blocked', 'Some drafts no longer exist');
  if (drafts.some((d) => d.status === 'draft'))
    throw new ApplyError('blocked', 'Only ready drafts can be applied');
  const todo = drafts.filter((d) => d.status !== 'applied');
  if (!todo.length) return { changes: [], noops: ids, backup: null, hash: null };

  const { text, rows, hash, problems } = await readRatings(ratesRepo);
  if (problems.length)
    throw new ApplyError(
      'blocked',
      `ratings.json has problems: line ${problems[0].line}: ${problems[0].message}`,
    );
  const plan = planApply({ ratings, rows, hash, drafts: todo, frames });
  if (!force && ((expectHash && expectHash !== hash) || plan.changedSinceDraft.length)) {
    throw new ApplyError(
      'changed',
      'ratings.json changed on disk since you looked (an edit by hand?). Review the changes and confirm to apply anyway.',
      { hash },
    );
  }
  if (plan.blocked.length)
    throw new ApplyError('blocked', plan.blocked[0].message, { blocked: plan.blocked });

  if (!plan.changes.length) {
    await store.setStatus(plan.noops, 'applied');
    log(`Nothing to write: ${plan.noops.length} draft(s) were already in the file`);
    return { changes: [], noops: plan.noops, backup: null, hash };
  }

  const newText = ratings.serializeRatings(plan.rows);
  const t = now();
  await fsp.mkdir(backupDir(deskDataDir), { recursive: true });
  await at('before-backup');
  const backupName = `${stamp(t)}-${randomBytes(3).toString('hex')}.json`;
  await writeFileAtomic(path.join(backupDir(deskDataDir), backupName), text);
  log(`Backup: ${backupName}`);
  await at('after-backup');

  const tmp = path.join(path.dirname(file), `.ratings.json.${randomBytes(6).toString('hex')}.tmp`);
  const fh = await fsp.open(tmp, 'wx');
  try {
    const half = Math.floor(newText.length / 2);
    await fh.writeFile(newText.slice(0, half));
    await at('mid-write');
    await fh.writeFile(newText.slice(half));
    await fh.sync();
  } finally {
    await fh.close();
  }
  await at('before-rename');
  await renameWithRetry(tmp, file);
  await at('after-rename');

  // Read back and verify: the exact text, every unchanged row, and each changed row.
  const back = await fsp.readFile(file, 'utf8');
  const backRows = ratings.parseRatings(back);
  const canon = (r) =>
    JSON.stringify(ratings.ROW_KEYS.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]));
  const changedAt = new Set(plan.changes.map((c) => c.line - 2));
  const ok =
    back === newText &&
    ratings.validateRatings(backRows).length === 0 &&
    rows.every((r, i) => changedAt.has(i) || canon(backRows[i]) === canon(r)) &&
    plan.changes.every((c) => canon(backRows[c.line - 2]) === canon(c.after));
  if (!ok) {
    await writeFileAtomic(file, text);
    throw new ApplyError(
      'verify',
      'The written file did not read back as planned; the previous file was restored',
    );
  }

  const wroteHash = sha256(newText);
  await writeFileAtomic(
    lastApplyFile(deskDataDir),
    JSON.stringify(
      {
        at: t,
        backup: backupName,
        previousHash: hash,
        wroteHash,
        drafts: [...plan.changes.map((c) => c.draftId)],
        undone: false,
      },
      null,
      2,
    ) + '\n',
  );
  await store.setStatus([...plan.changes.map((c) => c.draftId), ...plan.noops], 'applied');
  await at('after-mark');
  await pruneBackups(deskDataDir, backupName);
  log(`Wrote ${plan.changes.length} change(s) to data/ratings.json`);
  return { changes: plan.changes, noops: plan.noops, backup: backupName, hash: wroteHash };
}

/**
 * Restore the file the last apply replaced, if the file is still what it wrote.
 * The drafts of that apply become ready again.
 */
export async function undoLastApply({
  ratesRepo,
  deskDataDir,
  store,
  log = () => {},
  now = Date.now,
}) {
  const recFile = lastApplyFile(deskDataDir);
  if (!existsSync(recFile)) throw new ApplyError('nothing', 'There is no apply to undo');
  const rec = JSON.parse(await fsp.readFile(recFile, 'utf8'));
  if (rec.undone) throw new ApplyError('nothing', 'The last apply was already undone');
  const file = ratingsFile(ratesRepo);
  const current = await fsp.readFile(file, 'utf8');
  if (sha256(current) !== rec.wroteHash) {
    throw new ApplyError(
      'changed',
      'ratings.json changed since the last apply, so undo would lose those changes. Undo by hand from the backup if needed.',
      { backup: rec.backup },
    );
  }
  const previous = await fsp.readFile(path.join(backupDir(deskDataDir), rec.backup), 'utf8');
  await cleanTemps(ratesRepo);
  await writeFileAtomic(file, previous);
  if ((await fsp.readFile(file, 'utf8')) !== previous)
    throw new ApplyError('verify', 'The restored file did not read back correctly');
  await store.setStatus(rec.drafts, 'ready');
  rec.undone = true;
  rec.undoneAt = now();
  await writeFileAtomic(recFile, JSON.stringify(rec, null, 2) + '\n');
  log(`Restored data/ratings.json from ${rec.backup}`);
  return { restored: rec.backup, drafts: rec.drafts };
}

/** The last apply and the kept backups, newest first. */
export async function listBackups(deskDataDir) {
  const dir = backupDir(deskDataDir);
  if (!existsSync(dir)) return { last: null, files: [] };
  const names = (await fsp.readdir(dir))
    .filter((f) => /^\d{8}-\d{6}-[0-9a-f]{6}\.json$/.test(f))
    .sort()
    .reverse();
  const files = await Promise.all(
    names.map(async (name) => ({ name, bytes: (await fsp.stat(path.join(dir, name))).size })),
  );
  let last = null;
  try {
    last = JSON.parse(await fsp.readFile(lastApplyFile(deskDataDir), 'utf8'));
  } catch {
    // no apply yet
  }
  return { last, files };
}
