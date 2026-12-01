// Numbering and publishing of dropped frames into the frame host's working tree.
//
// Numbers are append-only: stills-ledger.jsonl holds one { id, frame, srcSha1 } line
// per published frame, so a source keeps its number forever (recognised by the SHA-1
// of its bytes; renaming a file changes nothing) and new sources get the next free
// numbers of their film. A published image is never replaced: if a target exists with
// other bytes, nothing is written at all.
//
// stills.json keeps its shape: films["<id>"] = { scenes: [title...], frames: [[frame,
// w, h, colour, group, scene index or -1], ...] }. Rows of frames published earlier are
// never changed; new rows are appended. The colour is the thumbnail reduced to one
// pixel. The index is written compactly, like the existing one.
//
// Order of writes, so a crash at any point converges on a rerun:
//   1. images: <name>.part then rename (leftover .part files are removed first);
//   2. ledger lines appended (the numbers are now fixed);
//   3. stills.json replaced atomically; rows of ledger frames missing from it are
//      rebuilt from the plan, so a crash between 2 and 3 heals on the next run.

import { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { renameWithRetry, writeFileAtomic } from '../core/fsx.js';
import { readManifestBySource, outPath } from './encode.js';
import { FILES, THUMB_EDGE, fullName, pad, parseJsonl, sha1, thumbName } from './settings.js';

export const LEDGER = 'stills-ledger.jsonl';
export const INDEX = 'stills.json';
const LANDING = 'index.html';

export class PublishError extends Error {
  constructor(message, problems = []) {
    super(message);
    this.name = 'PublishError';
    this.problems = problems;
  }
}

export async function readLedger(mediaDir) {
  const file = path.join(mediaDir, LEDGER);
  return existsSync(file) ? parseJsonl(await fsp.readFile(file, 'utf8')) : [];
}

/** The public index as text and parsed (a fresh index when the file does not exist). */
export async function readIndex(mediaDir) {
  const file = path.join(mediaDir, INDEX);
  if (!existsSync(file)) {
    return {
      text: null,
      index: {
        version: 1,
        updated: null,
        thumbEdge: THUMB_EDGE,
        paths: {
          full: 'stills/{id}/{frame}.avif',
          thumb: `stills/{id}/{frame}-${THUMB_EDGE}.avif`,
        },
        films: {},
      },
    };
  }
  const text = await fsp.readFile(file, 'utf8');
  return { text, index: JSON.parse(text) };
}

/**
 * Decide frame numbers, groups and scenes for one film's sources.
 *
 * @param {object} opts
 * @param {number} opts.id
 * @param {{ file: string, srcSha1: string, slot: number, title: string|null }[]} opts.sources
 *   in frame order (see groups.frameOrder)
 * @param {object[]} opts.ledger all ledger lines
 * @param {object} opts.index the parsed stills.json
 * @returns {{ frames: object[], conflicts: string[], duplicates: string[], leadKept: boolean }}
 *   frames: { file, srcSha1, frame, group, title, state: 'new'|'published'|'repair' }
 */
export function planFilm({ id, sources, ledger, index }) {
  const film = index.films?.[String(id)] ?? null;
  const rowOf = new Map((film?.frames ?? []).map((r) => [r[0], r]));
  const mine = new Map(); // srcSha1 -> frame, this film
  const other = new Map(); // srcSha1 -> "id/frame", other films
  let maxFrame = 0;
  for (const r of ledger) {
    if (r.id === id) {
      mine.set(r.srcSha1, r.frame);
      maxFrame = Math.max(maxFrame, r.frame);
    } else other.set(r.srcSha1, `${r.id}/${pad(r.frame)}`);
  }
  for (const r of film?.frames ?? []) maxFrame = Math.max(maxFrame, r[0]);
  let maxGroup = Math.max(-1, ...(film?.frames ?? []).map((r) => r[4]));

  const conflicts = [];
  const duplicates = [];
  const seen = new Map();
  const kept = [];
  for (const s of sources) {
    if (seen.has(s.srcSha1)) {
      duplicates.push(`${s.file} is byte-identical to ${seen.get(s.srcSha1)}; skipped`);
      continue;
    }
    seen.set(s.srcSha1, s.file);
    if (other.has(s.srcSha1)) {
      conflicts.push(
        `${s.file} is already published as ${other.get(s.srcSha1)} (another film); skipped`,
      );
      continue;
    }
    kept.push(s);
  }

  // A slot that holds an already published frame keeps that frame's group and title;
  // any other slot becomes a new group after the film's existing ones.
  const slotGroup = new Map();
  const slotTitle = new Map();
  for (const s of kept) {
    const f = mine.get(s.srcSha1);
    const row = f !== undefined ? rowOf.get(f) : null;
    if (row && !slotGroup.has(s.slot)) {
      slotGroup.set(s.slot, row[4]);
      slotTitle.set(s.slot, row[5] >= 0 ? film.scenes[row[5]] : null);
    }
  }
  let next = maxFrame + 1;
  const frames = [];
  for (const s of kept) {
    if (!slotGroup.has(s.slot)) {
      slotGroup.set(s.slot, ++maxGroup);
      slotTitle.set(s.slot, s.title ?? null);
    }
    const published = mine.get(s.srcSha1);
    let state = 'new';
    if (published !== undefined) state = rowOf.has(published) ? 'published' : 'repair';
    frames.push({
      file: s.file,
      srcSha1: s.srcSha1,
      frame: published ?? next++,
      group: slotGroup.get(s.slot),
      title: slotTitle.get(s.slot),
      state,
    });
  }
  return { frames, conflicts, duplicates, leadKept: !!film?.frames?.length };
}

async function colourOf(encodedDir, thumb, colours) {
  if (!colours[thumb.sha1]) {
    const px = await sharp(outPath(encodedDir, 'thumb', thumb.key))
      .resize(1, 1, { fit: 'cover' })
      .removeAlpha()
      .raw()
      .toBuffer();
    colours[thumb.sha1] = [...px].map((v) => v.toString(16).padStart(2, '0')).join('');
  }
  return colours[thumb.sha1];
}

/**
 * Publish (or, with dry, only plan) the frames of some films.
 *
 * @param {object} opts
 * @param {string} opts.mediaDir the frame host's working tree
 * @param {string} opts.encodedDir its encode folder
 * @param {{ id: number, sources: object[] }[]} opts.films sources as for planFilm
 * @param {boolean} [opts.dry]
 * @param {string} [opts.today] YYYY-MM-DD for the index's "updated" field
 * @param {{ at?: (step: string) => Promise<void>|void }} [opts.hooks] crash tests
 */
export async function publishFrames({
  mediaDir,
  encodedDir,
  films,
  dry = false,
  today = new Date().toISOString().slice(0, 10),
  hooks = {},
}) {
  const at = async (step) => hooks.at?.(step);
  const ledger = await readLedger(mediaDir);
  const { text: oldText, index } = await readIndex(mediaDir);
  const enc = {
    full: await readManifestBySource(encodedDir, 'full'),
    thumb: await readManifestBySource(encodedDir, 'thumb'),
  };
  const coloursFile = path.join(encodedDir, FILES.colours);
  const colours = existsSync(coloursFile)
    ? JSON.parse(await fsp.readFile(coloursFile, 'utf8'))
    : {};

  const problems = [];
  const notes = [];
  const plans = [];
  for (const { id, sources } of films) {
    const plan = planFilm({ id, sources, ledger, index });
    notes.push(...plan.conflicts, ...plan.duplicates);
    for (const f of plan.frames) {
      if (f.state === 'published') continue;
      f.full = enc.full.get(f.srcSha1);
      f.thumb = enc.thumb.get(f.srcSha1);
      if (!f.full || !f.thumb) {
        const missing = [!f.full && 'full', !f.thumb && 'thumb'].filter(Boolean).join(' and ');
        problems.push(`${id}/${pad(f.frame)} (${f.file}): not encoded (${missing})`);
      }
    }
    plans.push({ id, ...plan });
  }

  // Check every target before writing anything.
  const copies = [];
  let same = 0;
  let bytes = 0;
  for (const p of plans) {
    for (const f of p.frames) {
      if (f.state === 'published' || !f.full || !f.thumb) continue;
      for (const [kind, rec, name] of [
        ['full', f.full, fullName(f.frame)],
        ['thumb', f.thumb, thumbName(f.frame)],
      ]) {
        const rel = `stills/${p.id}/${name}`;
        const dst = path.join(mediaDir, 'stills', String(p.id), name);
        if (existsSync(dst)) {
          if (sha1(await fsp.readFile(dst)) === rec.sha1) {
            same++;
            continue;
          }
          problems.push(`${rel} exists with different bytes; published images are never replaced`);
          continue;
        }
        const src = outPath(encodedDir, kind, rec.key);
        if (!existsSync(src)) {
          problems.push(`${rel}: the encoded ${kind} file is missing; encode again`);
          continue;
        }
        copies.push({ src, dst, rel, bytes: rec.bytes });
        bytes += rec.bytes;
      }
    }
  }

  // New rows, ledger lines and the next index.
  const ledgerAdd = [];
  const next = structuredClone(index);
  next.films ??= {};
  for (const p of plans) {
    const add = p.frames.filter((f) => f.state !== 'published' && f.full && f.thumb);
    if (!add.length) continue;
    const film = (next.films[String(p.id)] ??= { scenes: [], frames: [] });
    for (const f of add) {
      if (f.state === 'new') ledgerAdd.push({ id: p.id, frame: f.frame, srcSha1: f.srcSha1 });
      let scene = -1;
      if (f.title) {
        scene = film.scenes.indexOf(f.title);
        if (scene < 0) scene = film.scenes.push(f.title) - 1;
      }
      const colour = await colourOf(encodedDir, f.thumb, colours);
      film.frames.push([f.frame, f.full.w, f.full.h, colour, f.group, scene]);
    }
    film.frames.sort((a, b) => a[0] - b[0]);
  }
  const changed =
    ledgerAdd.length > 0 || plans.some((p) => p.frames.some((f) => f.state === 'repair'));
  if (changed) next.updated = today;
  // Object keys that look like integers keep ascending order, as in the existing index.
  const nextText = changed ? JSON.stringify(next) : oldText;

  const summary = {
    dry,
    changed,
    films: plans.map((p) => ({
      id: p.id,
      leadKept: p.leadKept,
      frames: p.frames.map(({ file, frame, group, title, state }) => ({
        file,
        frame,
        group,
        title,
        state,
      })),
    })),
    copies: copies.map((c) => c.rel),
    copied: dry ? 0 : copies.length,
    alreadyPublished: same,
    bytes,
    ledgerAdded: ledgerAdd.length,
    problems,
    notes,
    indexText: nextText,
  };
  if (problems.length) {
    if (dry) return summary;
    throw new PublishError(`${problems.length} problem(s); nothing was published`, problems);
  }
  if (dry) return summary;
  if (!changed) {
    // A rerun after a crash between the index and the landing page finishes the job.
    await updateLandingCounts(mediaDir, index);
    return summary;
  }

  // 1. Images.
  for (const id of new Set(copies.map((c) => path.dirname(c.dst)))) {
    await fsp.mkdir(id, { recursive: true });
    for (const name of await fsp.readdir(id)) {
      if (name.endsWith('.part')) await fsp.rm(path.join(id, name), { force: true });
    }
  }
  for (const c of copies) {
    await fsp.copyFile(c.src, c.dst + '.part');
    await at('mid-copy');
    await renameWithRetry(c.dst + '.part', c.dst);
  }
  await at('after-copy');
  // 2. Ledger.
  if (ledgerAdd.length) {
    const file = path.join(mediaDir, LEDGER);
    if (existsSync(file)) {
      const t = await fsp.readFile(file, 'utf8');
      if (t.length && !t.endsWith('\n')) await fsp.appendFile(file, '\n');
    }
    await fsp.appendFile(file, ledgerAdd.map((r) => JSON.stringify(r)).join('\n') + '\n');
  }
  await at('after-ledger');
  // 3. Index, colours, the landing page's counts.
  await writeFileAtomic(path.join(mediaDir, INDEX), nextText);
  await at('after-index');
  await writeFileAtomic(coloursFile, JSON.stringify(colours));
  await updateLandingCounts(mediaDir, next);
  summary.copied = copies.length;
  return summary;
}

/** Keep the frame and film counts on the host's landing page current, if it has them. */
export async function updateLandingCounts(mediaDir, index) {
  const file = path.join(mediaDir, LANDING);
  if (!existsSync(file)) return false;
  const html = await fsp.readFile(file, 'utf8');
  const films = Object.keys(index.films).length;
  const frames = Object.values(index.films).reduce((s, f) => s + f.frames.length, 0);
  const re = /[\d,]+ still frames from [\d,]+ films/;
  if (!re.test(html)) return false;
  const out = html.replace(
    re,
    `${frames.toLocaleString('en')} still frames from ${films.toLocaleString('en')} films`,
  );
  if (out !== html) await writeFileAtomic(file, out);
  return out !== html;
}
