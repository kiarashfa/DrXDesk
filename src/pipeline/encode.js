// AVIF encoder for dropped frames, writing into the frame host's encode folder in the
// same format as its existing encodes, so both tools share one cache.
//
// Layout of the encode folder:
//   full/<key>.avif, thumb/<key>.avif   one file per source and kind, key = in-<sha1 16>
//   _manifest.jsonl                     { kind, key, src, srcSha1, w, h, bytes, sha1, enc }
//   _settings.json                      the settings each kind was started with (frozen)
//   _lock                               PID of the encoder using the folder
//   STOP                                created to ask a running encoder to stop
//   _encode.log                         one line per run and per failure
//
// Safe to stop at any moment and resume by running again:
//  - every output is written to <name>.part and renamed only when complete; leftovers
//    are deleted on start;
//  - the manifest line is the commit point: a source counts as done only when its line
//    is in the manifest AND the file exists with the recorded size;
//  - a run with settings that differ from the frozen ones is refused;
//  - STOP lets the files in progress finish, then the run ends;
//  - the lock stops two encoders writing to the same folder; a lock left by a process
//    that no longer exists is taken over.

import { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { ENC, FILES, KINDS, SETTINGS, parseJsonl, sha1 } from './settings.js';
import { renameWithRetry } from '../core/fsx.js';

export class EncodeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'EncodeError';
    this.code = code;
  }
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/** Manifest records of one kind, by key (the last line for a key wins). */
export async function readManifest(encodedDir, kind) {
  const file = path.join(encodedDir, FILES.manifest);
  const done = new Map();
  if (!existsSync(file)) return done;
  for (const r of parseJsonl(await fsp.readFile(file, 'utf8'))) {
    if (r.kind === kind) done.set(r.key, r);
  }
  return done;
}

/** Manifest records of one kind, by source SHA-1 (what the publisher looks up). */
export async function readManifestBySource(encodedDir, kind) {
  const out = new Map();
  for (const r of (await readManifest(encodedDir, kind)).values()) out.set(r.srcSha1, r);
  return out;
}

export const outPath = (encodedDir, kind, key) => path.join(encodedDir, kind, `${key}.avif`);

async function isDone(encodedDir, kind, rec) {
  if (!rec) return false;
  try {
    return (await fsp.stat(outPath(encodedDir, kind, rec.key))).size === rec.bytes;
  } catch {
    return false;
  }
}

/** Encode one buffer with the frozen settings of a kind. */
export async function encodeBuffer(input, kind) {
  const S = SETTINGS[kind];
  const { data, info } = await sharp(input)
    .resize({ width: S.maxEdge, height: S.maxEdge, fit: 'inside', withoutEnlargement: true })
    .avif({ quality: S.quality, effort: S.effort, chromaSubsampling: S.chromaSubsampling })
    .toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

async function takeLock(encodedDir, pid) {
  const file = path.join(encodedDir, FILES.lock);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fh = await fsp.open(file, 'wx');
      await fh.writeFile(String(pid));
      await fh.close();
      return async () => {
        try {
          if ((await fsp.readFile(file, 'utf8')).trim() === String(pid)) await fsp.rm(file);
        } catch {
          // already gone
        }
      };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const held = Number((await fsp.readFile(file, 'utf8').catch(() => '')).trim());
      if (pidAlive(held) && held !== pid) {
        throw new EncodeError(
          'locked',
          `Another encoder (process ${held}) is using the encode folder. Wait for it or stop it first.`,
        );
      }
      await fsp.rm(file, { force: true }); // stale lock from a killed run
    }
  }
  throw new EncodeError('locked', 'Could not take the encode lock.');
}

async function checkSettings(encodedDir, kinds) {
  const file = path.join(encodedDir, FILES.settings);
  const frozen = existsSync(file) ? JSON.parse(await fsp.readFile(file, 'utf8')) : {};
  for (const kind of kinds) {
    if (frozen[kind] && JSON.stringify(frozen[kind]) !== JSON.stringify(SETTINGS[kind])) {
      throw new EncodeError(
        'settings',
        `The ${kind} settings differ from the ones the encode folder was started with. Refusing to mix encodes.`,
      );
    }
  }
  const missing = kinds.filter((k) => !frozen[k]);
  if (missing.length) {
    const next = { ...frozen };
    for (const k of missing) next[k] = SETTINGS[k];
    await fsp.writeFile(file, JSON.stringify(next, null, 1));
  }
}

/**
 * Encode every source not yet encoded, for each kind.
 *
 * @param {object} opts
 * @param {string} opts.encodedDir
 * @param {{ key: string, src: string, file: string }[]} opts.sources key, the manifest's
 *   src label, and the absolute path of the source file
 * @param {string[]} [opts.kinds]
 * @param {number} [opts.workers]
 * @param {(e: object) => void} [opts.onEvent] { type: 'start'|'file'|'failed'|'end', ... }
 * @param {AbortSignal} [opts.signal] stops like STOP does (files in progress finish)
 * @param {number} [opts.pid]
 * @param {{ afterWrite?: (key: string, kind: string) => Promise<void>|void }} [opts.hooks]
 *   test hooks (crash tests)
 */
export async function encodeSources({
  encodedDir,
  sources,
  kinds = KINDS,
  workers = 4,
  onEvent = () => {},
  signal,
  pid = process.pid,
  hooks = {},
}) {
  for (const k of kinds) if (!SETTINGS[k]) throw new EncodeError('kind', `Unknown kind ${k}`);
  await fsp.mkdir(encodedDir, { recursive: true });
  for (const k of kinds) await fsp.mkdir(path.join(encodedDir, k), { recursive: true });
  const unlock = await takeLock(encodedDir, pid);
  const logLine = (msg) =>
    fsp.appendFile(path.join(encodedDir, FILES.log), `${new Date().toISOString()} ${msg}\n`);
  try {
    await checkSettings(encodedDir, kinds);
    for (const k of kinds) {
      for (const f of await fsp.readdir(path.join(encodedDir, k))) {
        if (f.endsWith('.part')) await fsp.rm(path.join(encodedDir, k, f), { force: true });
      }
    }
    const stopFile = path.join(encodedDir, FILES.stop);
    await fsp.rm(stopFile, { force: true });
    // A torn last line must not swallow the next record.
    const manifest = path.join(encodedDir, FILES.manifest);
    if (existsSync(manifest)) {
      const text = await fsp.readFile(manifest, 'utf8');
      if (text.length && !text.endsWith('\n')) await fsp.appendFile(manifest, '\n');
    }

    // One source per key (byte-identical copies share a key).
    const unique = [...new Map(sources.map((s) => [s.key, s])).values()];
    const todo = [];
    for (const kind of kinds) {
      const done = await readManifest(encodedDir, kind);
      for (const s of unique)
        if (!(await isDone(encodedDir, kind, done.get(s.key)))) todo.push({ ...s, kind });
    }
    const total = unique.length * kinds.length;
    let count = total - todo.length;
    let bytes = 0;
    let failed = 0;
    let stopped = false;
    onEvent({ type: 'start', total, done: count, todo: todo.length, enc: ENC });
    await logLine(`desk: ${unique.length} sources; to encode now ${todo.length}; ${ENC}`);

    let next = 0;
    const shouldStop = () => signal?.aborted || existsSync(stopFile);
    await Promise.all(
      Array.from({ length: Math.max(1, workers) }, async () => {
        while (next < todo.length) {
          if (shouldStop()) {
            stopped = true;
            return;
          }
          const s = todo[next++];
          try {
            const input = await fsp.readFile(s.file);
            const out = await encodeBuffer(input, s.kind);
            const p = outPath(encodedDir, s.kind, s.key);
            await fsp.writeFile(p + '.part', out.data);
            await renameWithRetry(p + '.part', p);
            await hooks.afterWrite?.(s.key, s.kind);
            // The manifest line is the commit point: written only after the file is in place.
            const rec = {
              kind: s.kind,
              key: s.key,
              src: s.src,
              srcSha1: sha1(input),
              w: out.w,
              h: out.h,
              bytes: out.data.length,
              sha1: sha1(out.data),
              enc: ENC,
            };
            await fsp.appendFile(manifest, JSON.stringify(rec) + '\n');
            bytes += out.data.length;
            count++;
            await onEvent({
              type: 'file',
              kind: s.kind,
              key: s.key,
              bytes: rec.bytes,
              done: count,
              total,
            });
          } catch (e) {
            failed++;
            await logLine(`FAILED ${s.src}: ${e.message}`);
            onEvent({ type: 'failed', kind: s.kind, key: s.key, src: s.src, error: e.message });
          }
        }
      }),
    );
    if (shouldStop()) stopped = true;
    await fsp.rm(stopFile, { force: true });
    const result = { stopped, done: count, total, failed, bytes, remaining: total - count };
    await logLine(
      `desk: ${stopped ? 'stopped' : 'finished'}: ${count}/${total} done, failed ${failed}`,
    );
    onEvent({ type: 'end', ...result });
    return result;
  } finally {
    await unlock();
  }
}

/** Ask a running encoder to stop after the files in progress. */
export async function requestStop(encodedDir) {
  await fsp.mkdir(encodedDir, { recursive: true });
  await fsp.writeFile(path.join(encodedDir, FILES.stop), '');
}

/**
 * Check encoded files: present, same size and hash as recorded, and decoding at the
 * recorded size. Returns { ok, pending, bad: [{ key, kind, problem }] }.
 */
export async function verifyEncoded({ encodedDir, keys, kinds = KINDS }) {
  let ok = 0;
  let pending = 0;
  const bad = [];
  for (const kind of kinds) {
    const done = await readManifest(encodedDir, kind);
    for (const key of keys) {
      const r = done.get(key);
      if (!r) {
        pending++;
        continue;
      }
      let buf;
      try {
        buf = await fsp.readFile(outPath(encodedDir, kind, key));
      } catch {
        bad.push({ key, kind, problem: 'missing' });
        continue;
      }
      if (buf.length !== r.bytes || sha1(buf) !== r.sha1) {
        bad.push({ key, kind, problem: 'size or hash differs' });
        continue;
      }
      const m = await sharp(buf)
        .metadata()
        .catch(() => null);
      if (!m || m.width !== r.w || m.height !== r.h) {
        bad.push({ key, kind, problem: `does not decode as ${r.w}x${r.h}` });
        continue;
      }
      ok++;
    }
  }
  return { ok, pending, bad };
}

/**
 * Remove damaged outputs found by verifyEncoded so the next run encodes them again.
 * Only files of the given keys under full/ and thumb/ are touched.
 */
export async function dropDamaged(encodedDir, bad) {
  for (const b of bad) await fsp.rm(outPath(encodedDir, b.kind, b.key), { force: true });
}
