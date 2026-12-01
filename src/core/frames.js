// A film's dropped frames, between upload and publish: the uploads folder
// (<uploadsDir>/<tmdbId>/: the files, index.json, groups.json, meta.json, previews/),
// the checks shown in the frame sheet (near duplicates, odd aspect ratios), the encode
// state, and a dry-run of the numbering. Publishing into the frame host happens only in
// a release.

import { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { writeFileAtomic } from './fsx.js';
import { dhash, nearPairs, toHex } from '../pipeline/dhash.js';
import { defaultGroups, frameOrder, reconcileGroups, validateGroups } from '../pipeline/groups.js';
import { readManifest } from '../pipeline/encode.js';
import { publishFrames, readIndex } from '../pipeline/publish.js';
import { KINDS, SITE_LIMIT, WARN_SHARE, sourceKey, thumbName } from '../pipeline/settings.js';

export const PREVIEW_EDGE = 480;
export const LARGE_EDGE = 1920;
const FILE_RE = /^[0-9a-f]{16}\.(png|jpg|webp|tif|bmp)$/;
const ASPECT_RANGE = [1.2, 2.8];
const ASPECT_DRIFT = 0.08;
const SMALL_EDGE = 1280;
const HASH_WORKERS = 4;
/** Bump when the hash changes, so cached hashes are made again. */
const HASH_VERSION = 2;

export class FramesError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'FramesError';
    this.status = status;
  }
}

export const isStoredName = (name) => typeof name === 'string' && FILE_RE.test(name);

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * @param {object} opts
 * @param {string} opts.uploadsDir
 * @param {string} opts.mediaRepo the frame host's working tree
 * @param {string} opts.encodedDir its encode folder
 * @param {string} opts.cacheDir DrXDesk's own cache (hashes of published frames)
 * @param {{ packSize: () => Promise<number> }} [opts.git] the frame host's git seam
 */
export function createFrames({ uploadsDir, mediaRepo, encodedDir, cacheDir, git }) {
  const dirOf = (id) => path.join(uploadsDir, String(id));
  const chains = new Map(); // id -> promise: writes to one film's folder run one at a time
  const serial = (id, fn) => {
    const step = (chains.get(id) ?? Promise.resolve()).then(fn);
    chains.set(
      id,
      step.catch(() => {}),
    );
    return step;
  };

  async function uploads(id) {
    const list = await readJson(path.join(dirOf(id), 'index.json'), []);
    return list.filter((e) => isStoredName(e.file) && existsSync(path.join(dirOf(id), e.file)));
  }

  /** Size and hash of each upload, cached in meta.json by content. */
  async function meta(id, list) {
    const file = path.join(dirOf(id), 'meta.json');
    const cache = await readJson(file, {});
    let dirty = false;
    const out = new Map();
    for (const e of list) {
      let m = cache[e.sha1]?.v === HASH_VERSION ? cache[e.sha1] : null;
      if (!m) {
        const abs = path.join(dirOf(id), e.file);
        try {
          // Stored orientation, as the encoder sees it (it does not rotate).
          const { width: w, height: h } = await sharp(abs).metadata();
          m = { v: HASH_VERSION, w, h, hash: toHex(await dhash(abs)) };
        } catch (err) {
          m = { v: HASH_VERSION, error: `Cannot read this image: ${err.message}` };
        }
        cache[e.sha1] = m;
        dirty = true;
      }
      out.set(e.file, m);
    }
    if (dirty) await serial(id, () => writeFileAtomic(file, JSON.stringify(cache) + '\n'));
    return out;
  }

  async function groups(id, list) {
    const files = list.map((e) => e.file);
    const saved = await readJson(path.join(dirOf(id), 'groups.json'), null);
    if (!saved) return { saved: false, savedAt: null, ...defaultGroups(files) };
    return { saved: true, savedAt: saved.savedAt ?? null, ...reconcileGroups(saved, files) };
  }

  async function saveGroups(id, input) {
    return serial(id, async () => {
      const list = await uploads(id);
      const clean = validateGroups(
        input,
        list.map((e) => e.file),
      );
      const doc = { ...clean, savedAt: new Date().toISOString() };
      await writeFileAtomic(
        path.join(dirOf(id), 'groups.json'),
        JSON.stringify(doc, null, 2) + '\n',
      );
      return doc;
    });
  }

  /** Remove one upload (the file, its preview and its index line). */
  async function remove(id, name) {
    if (!isStoredName(name)) throw new FramesError(400, 'Bad file name');
    return serial(id, async () => {
      const indexFile = path.join(dirOf(id), 'index.json');
      const list = await readJson(indexFile, []);
      const entry = list.find((e) => e.file === name);
      if (!entry) throw new FramesError(404, 'No such upload');
      await writeFileAtomic(
        indexFile,
        JSON.stringify(
          list.filter((e) => e.file !== name),
          null,
          2,
        ) + '\n',
      );
      await fsp.rm(path.join(dirOf(id), name), { force: true });
      for (const suffix of ['.webp', '-large.webp']) {
        await fsp.rm(path.join(dirOf(id), 'previews', name.replace(/\.\w+$/, suffix)), {
          force: true,
        });
      }
      return { removed: name };
    });
  }

  /**
   * A WebP of an upload for the browser (TIFF and BMP do not display there): small for
   * the sheet, large for the full-size preview.
   */
  async function preview(id, name, large = false) {
    if (!isStoredName(name)) throw new FramesError(400, 'Bad file name');
    const src = path.join(dirOf(id), name);
    if (!existsSync(src)) throw new FramesError(404, 'No such upload');
    const edge = large ? LARGE_EDGE : PREVIEW_EDGE;
    const out = path.join(
      dirOf(id),
      'previews',
      name.replace(/\.\w+$/, large ? '-large.webp' : '.webp'),
    );
    if (!existsSync(out)) {
      const buf = await sharp(src)
        .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: large ? 88 : 80 })
        .toBuffer();
      await writeFileAtomic(out, buf);
    }
    return fsp.readFile(out);
  }

  /** Sources in frame order, as the encoder and publisher take them. */
  async function sources(id) {
    const list = await uploads(id);
    const g = await groups(id, list);
    const byFile = new Map(list.map((e) => [e.file, e]));
    return frameOrder(g).map((o) => {
      const e = byFile.get(o.file);
      return {
        ...o,
        abs: path.join(dirOf(id), o.file),
        srcSha1: e.sha1,
        key: sourceKey(e.sha1),
        src: `desk/${id}/${o.file}`,
      };
    });
  }

  /**
   * Published frames of a film from the public index, with hashes of their tiles.
   * Published files never change, so a hash is computed once and kept in the cache;
   * concurrent requests for the same film share the work.
   */
  const hashing = new Map(); // id -> promise
  function published(id) {
    if (!hashing.has(id))
      hashing.set(
        id,
        publishedNow(id).finally(() => hashing.delete(id)),
      );
    return hashing.get(id);
  }
  async function publishedNow(id) {
    const { index } = await readIndex(mediaRepo);
    const film = index.films?.[String(id)];
    if (!film) return { scenes: [], frames: [] };
    const cacheFile = path.join(cacheDir, `published-dhash-v${HASH_VERSION}.json`);
    const cache = await readJson(cacheFile, {});
    const missing = film.frames
      .map((r) => r[0])
      .filter((frame) => !cache[`${id}/${frame}`])
      .map((frame) => ({
        k: `${id}/${frame}`,
        thumb: path.join(mediaRepo, 'stills', String(id), thumbName(frame)),
      }))
      .filter((m) => existsSync(m.thumb));
    const found = {};
    let next = 0;
    await Promise.all(
      Array.from({ length: HASH_WORKERS }, async () => {
        while (next < missing.length) {
          const m = missing[next++];
          try {
            found[m.k] = toHex(await dhash(m.thumb));
          } catch {
            // an unreadable published tile only loses the duplicate check
          }
        }
      }),
    );
    if (Object.keys(found).length) {
      await serial('cache', async () => {
        const fresh = await readJson(cacheFile, {});
        await fsp.mkdir(cacheDir, { recursive: true });
        await writeFileAtomic(cacheFile, JSON.stringify({ ...fresh, ...found }) + '\n');
      });
    }
    const frames = film.frames.map(([frame, w, h, colour, group, scene]) => ({
      frame,
      w,
      h,
      colour,
      group,
      scene,
      hash: cache[`${id}/${frame}`] ?? found[`${id}/${frame}`] ?? null,
    }));
    return { scenes: film.scenes, frames };
  }

  async function encodeState(srcs) {
    const out = {};
    for (const kind of KINDS) {
      const done = await readManifest(encodedDir, kind);
      out[kind] = srcs.filter(
        (s) => done.has(s.key) && existsSync(path.join(encodedDir, kind, `${s.key}.avif`)),
      ).length;
    }
    return { ...out, total: srcs.length };
  }

  function warnings(list, metaMap, pub) {
    const near = nearPairs(
      list.map((e) => ({ name: e.file, hash: metaMap.get(e.file)?.hash })).filter((x) => x.hash),
      pub.frames.filter((f) => f.hash).map((f) => ({ name: `#${f.frame}`, hash: f.hash })),
    );
    const ratios = [
      ...pub.frames.map((f) => f.w / f.h),
      ...list
        .map((e) => metaMap.get(e.file))
        .filter((m) => m?.w)
        .map((m) => m.w / m.h),
    ];
    const typical = ratios.length ? median(ratios) : null;
    const aspect = [];
    const small = [];
    const unreadable = [];
    for (const e of list) {
      const m = metaMap.get(e.file);
      if (!m || m.error) {
        unreadable.push({ file: e.file, error: m?.error ?? 'unknown' });
        continue;
      }
      const r = m.w / m.h;
      if (r < ASPECT_RANGE[0] || r > ASPECT_RANGE[1]) {
        aspect.push({ file: e.file, ratio: round2(r), why: 'unusual for a film frame' });
      } else if (typical && Math.abs(r - typical) / typical > ASPECT_DRIFT) {
        aspect.push({
          file: e.file,
          ratio: round2(r),
          typical: round2(typical),
          why: 'differs from the other frames of this film',
        });
      }
      if (Math.max(m.w, m.h) < SMALL_EDGE) small.push({ file: e.file, w: m.w, h: m.h });
    }
    return { near, aspect, small, unreadable };
  }

  /** Everything the frame sheet shows for a film. */
  async function sheet(id) {
    const list = await uploads(id);
    const [metaMap, g, pub] = await Promise.all([meta(id, list), groups(id, list), published(id)]);
    const srcs = await sources(id);
    let plan = null;
    if (srcs.length) {
      const dry = await publishFrames({
        mediaDir: mediaRepo,
        encodedDir,
        films: [{ id, sources: srcs }],
        dry: true,
      });
      plan = {
        frames: dry.films[0].frames,
        notes: dry.notes,
        problems: dry.problems,
        leadKept: dry.films[0].leadKept,
      };
    }
    return {
      id,
      uploads: list.map((e) => ({ ...e, ...(metaMap.get(e.file) ?? {}) })),
      groups: g,
      published: pub,
      encode: await encodeState(srcs),
      warnings: warnings(list, metaMap, pub),
      plan,
    };
  }

  /** Films that have uploads, with counts and the saved state. */
  async function pending() {
    if (!existsSync(uploadsDir)) return [];
    const out = [];
    for (const d of await fsp.readdir(uploadsDir, { withFileTypes: true })) {
      if (!d.isDirectory() || !/^[1-9]\d{0,9}$/.test(d.name)) continue;
      const id = Number(d.name);
      const list = await uploads(id);
      if (!list.length) continue;
      const srcs = await sources(id);
      const g = await readJson(path.join(dirOf(id), 'groups.json'), null);
      out.push({
        id,
        files: list.length,
        bytes: list.reduce((s, e) => s + e.bytes, 0),
        savedAt: g?.savedAt ?? null,
        encode: await encodeState(srcs),
      });
    }
    return out;
  }

  let sizeCache = null;
  /** Bytes under stills/, cached until stills.json changes. */
  async function stillsBytes() {
    const idx = path.join(mediaRepo, 'stills.json');
    const mtime = existsSync(idx) ? (await fsp.stat(idx)).mtimeMs : 0;
    if (sizeCache?.mtime === mtime) return sizeCache.bytes;
    let bytes = 0;
    const root = path.join(mediaRepo, 'stills');
    if (existsSync(root)) {
      for (const d of await fsp.readdir(root, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        for (const f of await fsp.readdir(path.join(root, d.name), { withFileTypes: true })) {
          if (f.isFile()) bytes += (await fsp.stat(path.join(root, d.name, f.name))).size;
        }
      }
    }
    sizeCache = { mtime, bytes };
    return bytes;
  }

  /** Size meter: published frames plus waiting ones against the 1 GB limits. */
  async function meter() {
    const [stills, films, pack] = await Promise.all([
      stillsBytes(),
      pending(),
      git ? git.packSize().catch(() => null) : null,
    ]);
    // Waiting frames: encoded sizes where known, else the upload size as an estimate.
    let waiting = 0;
    let estimated = false;
    const full = await readManifest(encodedDir, 'full');
    const thumb = await readManifest(encodedDir, 'thumb');
    for (const f of films) {
      for (const s of await sources(f.id)) {
        const a = full.get(s.key);
        const b = thumb.get(s.key);
        if (a && b) waiting += a.bytes + b.bytes;
        else {
          waiting += Math.round((await fsp.stat(s.abs)).size * 0.15);
          estimated = true;
        }
      }
    }
    const share = (stills + waiting) / SITE_LIMIT;
    return {
      limit: SITE_LIMIT,
      warnAt: WARN_SHARE,
      stills,
      waiting,
      estimated,
      share,
      warn: share > WARN_SHARE,
      pack,
      packShare: pack == null ? null : pack / SITE_LIMIT,
      packWarn: pack != null && pack / SITE_LIMIT > WARN_SHARE,
    };
  }

  return { uploads, sheet, saveGroups, remove, preview, sources, published, pending, meter };
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const round2 = (x) => Math.round(x * 100) / 100;
