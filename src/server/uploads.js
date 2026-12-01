// Frame uploads: one file per request, the original name in the X-File-Name header
// (URI-encoded), the bytes as the body. Files are stored under a generated name
// (<first 16 hex of SHA-1>.<type>) in <uploadsDir>/<tmdbId>/, never under the client's
// name; index.json in that folder keeps the original names in arrival order.
//
// Checks: name rules (no paths, no Windows reserved or illegal names), extension
// allowlist, size limit while streaming, file count per film, and the content must be a
// real image (signature check; a full decode follows when frames are processed).

import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import { HttpError } from './http.js';
import { renameWithRetry, writeFileAtomic } from '../core/fsx.js';

export const UPLOAD_LIMITS = Object.freeze({
  maxBytes: 60 * 1024 * 1024,
  maxFiles: 200,
  maxNameLength: 180,
});

const EXT_TYPE = {
  png: 'png',
  jpg: 'jpeg',
  jpeg: 'jpeg',
  webp: 'webp',
  tif: 'tiff',
  tiff: 'tiff',
  bmp: 'bmp',
};
const TYPE_EXT = { png: 'png', jpeg: 'jpg', webp: 'webp', tiff: 'tif', bmp: 'bmp' };
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$)$/i;

/**
 * Validate a client file name. Returns { name, ext } or throws HttpError(400).
 * @param {unknown} raw the decoded name
 */
export function checkName(raw) {
  const bad = (why) => {
    throw new HttpError(400, `File name rejected: ${why}`);
  };
  if (typeof raw !== 'string' || raw.length === 0) bad('empty');
  if (raw.length > UPLOAD_LIMITS.maxNameLength) bad('too long');
  if ([...raw].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) {
    bad('control characters');
  }
  if (/[\\/]/.test(raw)) bad('folders are not allowed');
  if (/[<>:"|?*]/.test(raw)) bad('characters Windows does not allow');
  if (raw === '.' || raw === '..' || raw.startsWith('.')) bad('hidden or relative name');
  if (/[. ]$/.test(raw)) bad('ends with a dot or space');
  const stem = raw.split('.')[0].trim();
  if (RESERVED.test(stem)) bad('reserved Windows name');
  const ext = raw.includes('.') ? raw.slice(raw.lastIndexOf('.') + 1).toLowerCase() : '';
  if (!EXT_TYPE[ext]) bad('only PNG, JPG, WebP, TIFF and BMP');
  return { name: raw, ext };
}

/** Identify an image by its first bytes. */
export function sniff(buf) {
  const b = buf ?? Buffer.alloc(0);
  const at = (i, ...bytes) => bytes.every((x, k) => b[i + k] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'jpeg';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'webp';
  if (at(0, 0x49, 0x49, 0x2a, 0x00) || at(0, 0x4d, 0x4d, 0x00, 0x2a)) return 'tiff';
  if (at(0, 0x42, 0x4d) && b.length >= 26) return 'bmp';
  return null;
}

const chains = new Map(); // folder -> promise: index.json updates one at a time

/**
 * Receive one upload.
 * @param {import('node:http').IncomingMessage} req
 * @param {{ uploadsDir: string, tmdbId: number, limits?: typeof UPLOAD_LIMITS }} opts
 */
export async function receiveUpload(req, { uploadsDir, tmdbId, limits = UPLOAD_LIMITS }) {
  let original;
  try {
    original = decodeURIComponent(String(req.headers['x-file-name'] ?? ''));
  } catch {
    throw new HttpError(400, 'File name rejected: bad encoding');
  }
  checkName(original);
  const declared = Number(req.headers['content-length'] ?? NaN);
  if (declared > limits.maxBytes) throw new HttpError(413, 'File too large');

  const dir = path.join(uploadsDir, String(tmdbId));
  await fsp.mkdir(dir, { recursive: true });
  const indexFile = path.join(dir, 'index.json');
  const readIndex = async () => {
    try {
      return JSON.parse(await fsp.readFile(indexFile, 'utf8'));
    } catch {
      return [];
    }
  };
  if ((await readIndex()).length >= limits.maxFiles) {
    throw new HttpError(409, `This film already has ${limits.maxFiles} uploaded files`);
  }

  const tmp = path.join(dir, `.${randomBytes(8).toString('hex')}.part`);
  const hash = createHash('sha1');
  let size = 0;
  let head = Buffer.alloc(0);
  await new Promise((resolve, reject) => {
    const out = createWriteStream(tmp, { flags: 'wx' });
    let failed = false;
    const fail = (err) => {
      if (failed) return;
      failed = true;
      req.unpipe?.(out);
      req.resume();
      // Wait until the file is closed (an open still pending would otherwise create the
      // temp file after it was removed).
      out.once('close', () => reject(err));
      out.destroy();
    };
    req.on('data', (c) => {
      size += c.length;
      if (head.length < 32) head = Buffer.concat([head, c]).subarray(0, 32);
      if (size > limits.maxBytes) return fail(new HttpError(413, 'File too large'));
      hash.update(c);
      if (!out.write(c)) {
        req.pause();
        out.once('drain', () => req.resume());
      }
    });
    req.on('end', () => {
      if (!failed) out.end(resolve);
    });
    req.on('error', fail);
    out.on('error', fail);
  }).catch(async (e) => {
    await fsp.rm(tmp, { force: true });
    throw e;
  });

  const type = sniff(head);
  if (size === 0 || !type) {
    await fsp.rm(tmp, { force: true });
    throw new HttpError(415, 'Not an image (PNG, JPG, WebP, TIFF or BMP)');
  }
  const sha1 = hash.digest('hex');
  const stored = `${sha1.slice(0, 16)}.${TYPE_EXT[type]}`;
  const target = path.join(dir, stored);

  const prev = chains.get(dir) ?? Promise.resolve();
  const step = prev.then(async () => {
    const index = await readIndex();
    const existing = index.find((e) => e.sha1 === sha1);
    if (existing || existsSync(target)) {
      await fsp.rm(tmp, { force: true });
      return { ...(existing ?? { file: stored, sha1 }), duplicate: true };
    }
    if (index.length >= limits.maxFiles) {
      await fsp.rm(tmp, { force: true });
      throw new HttpError(409, `This film already has ${limits.maxFiles} uploaded files`);
    }
    await renameWithRetry(tmp, target);
    const entry = {
      file: stored,
      original,
      bytes: size,
      sha1,
      type,
      addedAt: new Date().toISOString(),
    };
    index.push(entry);
    await writeFileAtomic(indexFile, JSON.stringify(index, null, 2) + '\n');
    return { ...entry, duplicate: false };
  });
  chains.set(
    dir,
    step.catch(() => {}),
  );
  return step;
}
