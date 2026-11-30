// File helpers for state that must never be half-written.

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const RETRY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

/**
 * Rename with a short retry: on Windows, antivirus scanners and indexers briefly hold
 * freshly written files open, which makes a rename fail with EBUSY or EPERM.
 * @param {string} from
 * @param {string} to
 * @param {{ attempts?: number, delayMs?: number, rename?: typeof fsp.rename }} [opts]
 */
export async function renameWithRetry(from, to, opts = {}) {
  const { attempts = 8, delayMs = 50, rename = fsp.rename } = opts;
  for (let i = 1; ; i++) {
    try {
      return await rename(from, to);
    } catch (e) {
      if (!RETRY_CODES.has(e.code) || i >= attempts) {
        const err = new Error(
          `Could not replace ${path.basename(to)} (${e.code}); another program may have it open. ` +
            'Close it and try again.',
        );
        err.code = e.code;
        err.cause = e;
        throw err;
      }
      await new Promise((r) => setTimeout(r, delayMs * i));
    }
  }
}

/**
 * Write a file atomically: write a temp file in the same folder, flush it, then rename
 * it over the target. Readers see either the old or the new content, never a mix.
 * @param {string} file
 * @param {string|Buffer} data
 * @param {{ rename?: typeof fsp.rename }} [opts]
 */
export async function writeFileAtomic(file, data, opts = {}) {
  const dir = path.dirname(file);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${randomBytes(6).toString('hex')}.tmp`);
  const fh = await fsp.open(tmp, 'wx');
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await renameWithRetry(tmp, file, opts);
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    throw e;
  }
}
