// Applying drafts to the ratings file: the plan rules, a full apply with backup and
// verification, change detection, undo, backup pruning, and crash safety (the applying
// process is killed at every step; the file is always either the old or the new one,
// and rerunning converges). Everything runs on a throwaway copy of the ratings repo:
// its shared modules and the real data/ratings.json, copied into a temp folder.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULTS, DESK_ROOT } from '../../src/core/config.js';
import { createDraftStore } from '../../src/core/drafts.js';
import {
  ApplyError,
  MAX_BACKUPS,
  applyDrafts,
  listBackups,
  planApply,
  previewApply,
  undoLastApply,
} from '../../src/core/apply.js';
import { readRatings, sharedModules } from '../../src/core/rates.js';

const realRepo = path.resolve(DESK_ROOT, DEFAULTS.ratesRepo);
const present =
  existsSync(path.join(realRepo, 'shared', 'ratings.mjs')) &&
  existsSync(path.join(realRepo, 'data', 'ratings.json'));

let tmp, repo, deskData, store, R;
const file = () => path.join(repo, 'data', 'ratings.json');
const read = () => readFileSync(file(), 'utf8');

/** A draft as the server makes it: base hash, and the existing row for re-rate/edit. */
async function draft(kind, fields) {
  const { rows, hash } = await readRatings(repo);
  const base = { hash };
  if (kind !== 'add') {
    const of = fields.of ?? fields.tmdbId;
    const i = rows.findIndex((r) => R.rowIds(r).includes(of));
    base.line = R.lineOfRow(i);
    base.row = rows[i];
    fields = {
      title: rows[i].title,
      year: rows[i].year,
      tmdbId: rows[i].tmdbId,
      scores: rows[i].scores,
      ...fields,
    };
  }
  delete fields.of;
  return store.create({ kind, status: 'ready', base, ...fields });
}

beforeEach(async () => {
  if (!present) return;
  tmp = mkdtempSync(path.join(tmpdir(), 'drxdesk-apply-'));
  repo = path.join(tmp, 'rates');
  mkdirSync(path.join(repo, 'data'), { recursive: true });
  cpSync(path.join(realRepo, 'shared'), path.join(repo, 'shared'), { recursive: true });
  cpSync(path.join(realRepo, 'data', 'ratings.json'), file());
  deskData = path.join(tmp, 'desk');
  mkdirSync(deskData);
  store = createDraftStore({ file: path.join(deskData, 'drafts.json') });
  ({ ratings: R } = await sharedModules(repo));
});
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const NEW = {
  tmdbId: 549509,
  title: 'The Brutalist',
  year: 2024,
  scores: [5, 4, 4, 3, 5, 5, 5, 5, 4, 5],
};

describe.skipIf(!present)('plan', () => {
  it('appends a new film at the end with ratedAt and keeps every other row', async () => {
    const before = await readRatings(repo);
    const d = await draft('add', { ...NEW });
    const plan = planApply({
      ratings: R,
      rows: before.rows,
      hash: before.hash,
      drafts: [d],
      frames: new Map(),
    });
    expect(plan.blocked).toEqual([]);
    expect(plan.rows.length).toBe(before.rows.length + 1);
    expect(plan.rows.slice(0, -1)).toEqual(before.rows);
    expect(plan.rows.at(-1)).toEqual({
      ...NEW,
      ratedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
    expect(plan.changes[0].line).toBe(before.rows.length + 2);
  });

  it('blocks a duplicate id and a duplicate title plus year', async () => {
    const { rows, hash } = await readRatings(repo);
    const dupId = await store.create({
      kind: 'add',
      status: 'ready',
      tmdbId: 603,
      title: 'Another Name',
      year: 1999,
      scores: NEW.scores,
      base: { hash },
    });
    const dupTitle = await store.create({
      kind: 'add',
      status: 'ready',
      tmdbId: 999999999,
      title: 'THE MATRIX',
      year: 1999,
      scores: NEW.scores,
      base: { hash },
    });
    const plan = planApply({
      ratings: R,
      rows,
      hash,
      drafts: [dupId, dupTitle],
      frames: new Map(),
    });
    expect(plan.changes).toEqual([]);
    expect(plan.blocked.map((b) => b.reason)).toEqual(['duplicate', 'duplicate']);
    expect(plan.blocked[0].message).toMatch(/Already rated on line \d+: The Matrix \(1999\)/);
  });

  it('blocks two drafts for the same new film in one apply', async () => {
    const { rows, hash } = await readRatings(repo);
    const a = await draft('add', { ...NEW });
    const b = await draft('add', { ...NEW, scores: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1] });
    const plan = planApply({ ratings: R, rows, hash, drafts: [a, b], frames: new Map() });
    expect(plan.changes).toHaveLength(1);
    expect(plan.blocked[0].reason).toBe('duplicate');
  });

  it('re-rates in place, keeping order and the rest of the row', async () => {
    const { rows, hash } = await readRatings(repo);
    const d = await draft('rerate', { tmdbId: 673, scores: [4, 4, 5, 4, 3, 4, 5, 5, 5, 5] });
    const plan = planApply({ ratings: R, rows, hash, drafts: [d], frames: new Map() });
    const i = d.base.line - 2;
    expect(plan.rows[i]).toEqual({ ...rows[i], scores: [4, 4, 5, 4, 3, 4, 5, 5, 5, 5] });
    expect(plan.rows.filter((r, k) => k !== i)).toEqual(rows.filter((r, k) => k !== i));
  });

  it('refuses a re-rate whose row changed since the draft was made', async () => {
    const d = await draft('rerate', { tmdbId: 673, scores: [4, 4, 5, 4, 3, 4, 5, 5, 5, 5] });
    const { rows, hash } = await readRatings(repo);
    rows[d.base.line - 2] = { ...rows[d.base.line - 2], title: 'Changed by hand' };
    const plan = planApply({ ratings: R, rows, hash, drafts: [d], frames: new Map() });
    expect(plan.blocked[0].reason).toBe('changed');
  });

  it('edits title and year; moving the TMDB id is blocked while frames exist', async () => {
    const { rows, hash } = await readRatings(repo);
    const title = await draft('edit', {
      tmdbId: 974576,
      of: 974576,
      title: 'Conclave (fixed)',
      year: 2024,
    });
    const move = await draft('edit', { of: 974576, tmdbId: 1203466 });
    const free = await draft('edit', { of: 964318, tmdbId: 1203466 });
    const clash = await draft('edit', { of: 964318, tmdbId: 603 });
    const plan = (ds, frames) => planApply({ ratings: R, rows, hash, drafts: ds, frames });
    expect(plan([title], new Map()).changes[0].after.title).toBe('Conclave (fixed)');
    const blocked = plan([move], new Map([[974576, 14]]));
    expect(blocked.blocked[0]).toMatchObject({ reason: 'frames' });
    expect(blocked.blocked[0].message).toMatch(/never renamed/);
    expect(plan([free], new Map()).changes[0]).toMatchObject({ kind: 'edit', idChange: true });
    expect(plan([clash], new Map()).blocked[0].reason).toBe('duplicate');
  });

  it('treats a change already in the file as done', async () => {
    const d = await draft('add', { ...NEW });
    await applyDrafts({
      ratesRepo: repo,
      deskDataDir: deskData,
      store,
      ids: [d.id],
      frames: new Map(),
      force: true,
    });
    const { rows, hash } = await readRatings(repo);
    const plan = planApply({
      ratings: R,
      rows,
      hash,
      drafts: [{ ...d, status: 'ready' }],
      frames: new Map(),
    });
    expect(plan.noops).toEqual([d.id]);
    expect(plan.changes).toEqual([]);
  });
});

describe.skipIf(!present)('apply', () => {
  it('writes, backs up, verifies, records and marks drafts applied; a rerun is a no-op', async () => {
    const old = read();
    const add = await draft('add', { ...NEW });
    const rerate = await draft('rerate', { tmdbId: 673, scores: [4, 4, 5, 4, 3, 4, 5, 5, 5, 5] });
    const preview = await previewApply({
      ratesRepo: repo,
      drafts: [add, rerate],
      frames: new Map(),
    });
    expect(preview.changes.map((c) => c.kind)).toEqual(['add', 'rerate']);
    const r = await applyDrafts({
      ratesRepo: repo,
      deskDataDir: deskData,
      store,
      ids: [add.id, rerate.id],
      expectHash: preview.hash,
      frames: new Map(),
    });
    const now = read();
    const oldLines = old.split('\n');
    const newLines = now.split('\n');
    expect(newLines.length).toBe(oldLines.length + 1);
    // New lines: the re-rated row, the old last row (now with a comma) and the new film.
    const oldSet = new Set(oldLines);
    expect(newLines.filter((l) => !oldSet.has(l))).toHaveLength(3);
    expect(newLines.at(-2)).toBe(']');
    expect(newLines.at(-3)).toMatch(/^\{"title":"The Brutalist","year":2024,"tmdbId":549509,/);
    expect(R.serializeRatings(R.parseRatings(now))).toBe(now);
    const { last, files } = await listBackups(deskData);
    expect(files).toHaveLength(1);
    expect(readFileSync(path.join(deskData, 'backups', 'ratings', r.backup), 'utf8')).toBe(old);
    expect(last).toMatchObject({ backup: r.backup, drafts: [add.id, rerate.id], undone: false });
    expect((await store.list()).every((d) => d.status === 'applied')).toBe(true);
    const again = await applyDrafts({
      ratesRepo: repo,
      deskDataDir: deskData,
      store,
      ids: [add.id, rerate.id],
      frames: new Map(),
    });
    expect(again.changes).toEqual([]);
    expect(read()).toBe(now);
  });

  it('asks before applying when the file changed since the draft (hand edit), then applies on confirm', async () => {
    const d = await draft('add', { ...NEW });
    writeFileSync(
      file(),
      read().replace('"title":"The Matrix"', '"title":"The Matrix "'.trimEnd().replace(' "', '"')),
    );
    const rows = R.parseRatings(read());
    rows[0] = { ...rows[0], scores: rows[0].scores.map(() => 3) };
    writeFileSync(file(), R.serializeRatings(rows));
    const err = await applyDrafts({
      ratesRepo: repo,
      deskDataDir: deskData,
      store,
      ids: [d.id],
      frames: new Map(),
    }).catch((e) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect(err.code).toBe('changed');
    const ok = await applyDrafts({
      ratesRepo: repo,
      deskDataDir: deskData,
      store,
      ids: [d.id],
      frames: new Map(),
      force: true,
    });
    expect(ok.changes).toHaveLength(1);
  });

  it('refuses when the file differs from what the preview saw', async () => {
    const d = await draft('add', { ...NEW });
    const err = await applyDrafts({
      ratesRepo: repo,
      deskDataDir: deskData,
      store,
      ids: [d.id],
      expectHash: 'a'.repeat(64),
      frames: new Map(),
    }).catch((e) => e);
    expect(err.code).toBe('changed');
  });

  it('refuses drafts that are not ready, and blocked drafts', async () => {
    const { hash } = await readRatings(repo);
    const open = await store.create({
      kind: 'add',
      tmdbId: 1,
      title: 'Unfinished',
      year: 2020,
      scores: [1, null, 1, 1, 1, 1, 1, 1, 1, 1],
      base: { hash },
    });
    expect(
      (
        await applyDrafts({
          ratesRepo: repo,
          deskDataDir: deskData,
          store,
          ids: [open.id],
          frames: new Map(),
        }).catch((e) => e)
      ).code,
    ).toBe('blocked');
    const dup = await store.create({
      kind: 'add',
      status: 'ready',
      tmdbId: 603,
      title: 'Dup',
      year: 1999,
      scores: NEW.scores,
      base: { hash },
    });
    const old = read();
    const err = await applyDrafts({
      ratesRepo: repo,
      deskDataDir: deskData,
      store,
      ids: [dup.id],
      frames: new Map(),
    }).catch((e) => e);
    expect(err.code).toBe('blocked');
    expect(read()).toBe(old);
  });

  it('undo restores the previous file only if nothing changed since the apply', async () => {
    const old = read();
    const d = await draft('add', { ...NEW });
    await applyDrafts({
      ratesRepo: repo,
      deskDataDir: deskData,
      store,
      ids: [d.id],
      frames: new Map(),
    });
    const u = await undoLastApply({ ratesRepo: repo, deskDataDir: deskData, store });
    expect(read()).toBe(old);
    expect(u.drafts).toEqual([d.id]);
    expect((await store.get(d.id)).status).toBe('ready');
    expect(
      (await undoLastApply({ ratesRepo: repo, deskDataDir: deskData, store }).catch((e) => e)).code,
    ).toBe('nothing');
    await applyDrafts({
      ratesRepo: repo,
      deskDataDir: deskData,
      store,
      ids: [d.id],
      frames: new Map(),
      force: true,
    });
    writeFileSync(file(), read() + '\n');
    const err = await undoLastApply({ ratesRepo: repo, deskDataDir: deskData, store }).catch(
      (e) => e,
    );
    expect(err.code).toBe('changed');
  });

  it(`keeps at most ${MAX_BACKUPS} backups`, async () => {
    const dir = path.join(deskData, 'backups', 'ratings');
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < MAX_BACKUPS + 5; i++)
      writeFileSync(path.join(dir, `20200101-0000${String(i).padStart(2, '0')}-aaaaaa.json`), 'x');
    const d = await draft('add', { ...NEW });
    const r = await applyDrafts({
      ratesRepo: repo,
      deskDataDir: deskData,
      store,
      ids: [d.id],
      frames: new Map(),
    });
    const kept = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'last-apply.json');
    expect(kept).toHaveLength(MAX_BACKUPS);
    expect(kept).toContain(r.backup);
  });
});

describe.skipIf(!present)('crash safety', () => {
  const STEPS = [
    'before-backup',
    'after-backup',
    'mid-write',
    'before-rename',
    'after-rename',
    'after-mark',
  ];
  const killer = () => {
    const f = path.join(tmp, 'killer.mjs');
    const url = (p) => pathToFileURL(path.join(DESK_ROOT, p)).href;
    writeFileSync(
      f,
      `import { applyDrafts } from ${JSON.stringify(url('src/core/apply.js'))};
import { createDraftStore } from ${JSON.stringify(url('src/core/drafts.js'))};
const [repo, desk, ids, step] = process.argv.slice(2);
const store = createDraftStore({ file: desk + '/drafts.json' });
await applyDrafts({ ratesRepo: repo, deskDataDir: desk, store, ids: ids.split(','), frames: new Map(),
  hooks: { at: (s) => { if (s === step) process.kill(process.pid, 'SIGKILL'); } } });
process.exit(0);
`,
    );
    return f;
  };
  const runKilled = (script, ids, step) =>
    new Promise((resolve) => {
      const c = spawn(process.execPath, [script, repo, deskData, ids.join(','), step], {
        stdio: 'ignore',
      });
      c.on('exit', (code, signal) => resolve({ code, signal }));
    });

  it.each(STEPS)(
    'killed at %s: the file is the old or the new one, and a rerun converges',
    async (step) => {
      const old = read();
      const add = await draft('add', { ...NEW });
      const rerate = await draft('rerate', { tmdbId: 673, scores: [4, 4, 5, 4, 3, 4, 5, 5, 5, 5] });
      const { rows, hash } = await readRatings(repo);
      const expected = R.serializeRatings(
        planApply({ ratings: R, rows, hash, drafts: [add, rerate], frames: new Map() }).rows,
      );

      const exit = await runKilled(killer(), [add.id, rerate.id], step);
      expect(exit.code === 0 && !exit.signal).toBe(false);
      const mid = read();
      expect(mid === old || mid === expected).toBe(true);
      expect(mid === expected).toBe(['after-rename', 'after-mark'].includes(step));

      await applyDrafts({
        ratesRepo: repo,
        deskDataDir: deskData,
        store,
        ids: [add.id, rerate.id],
        frames: new Map(),
        force: true,
      });
      expect(read()).toBe(expected);
      expect(R.parseRatings(read()).filter((r) => R.rowIds(r).includes(549509))).toHaveLength(1);
      expect(readdirSync(path.join(repo, 'data')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
      expect((await store.list()).every((d) => d.status === 'applied')).toBe(true);
    },
  );
});
