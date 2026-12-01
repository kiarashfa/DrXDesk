// Frozen frame settings and names shared by the encoder and the publisher. They match
// the frame host's existing encodes exactly; a change of settings is refused by the
// encoder (see encode.js), so these values are part of the host's format.

import { createHash } from 'node:crypto';
import sharp from 'sharp';

export const SETTINGS = Object.freeze({
  full: Object.freeze({
    maxEdge: 1920,
    format: 'avif',
    quality: 60,
    effort: 5,
    chromaSubsampling: '4:2:0',
  }),
  thumb: Object.freeze({
    maxEdge: 640,
    format: 'avif',
    quality: 60,
    effort: 5,
    chromaSubsampling: '4:2:0',
  }),
});
export const KINDS = Object.freeze(['full', 'thumb']);

/** Long edge of the gallery tiles, also part of their public file name. */
export const THUMB_EDGE = 640;

/** GitHub Pages limit for one published site, and the recommended repository size. */
export const SITE_LIMIT = 1024 ** 3;
export const WARN_SHARE = 0.85;

/** Library versions, recorded with every encoded file. */
export const ENC = `sharp ${sharp.versions.sharp} / libheif ${sharp.versions.heif} / aom ${sharp.versions.aom}`;

/** Bookkeeping files in the encode folder. */
export const FILES = Object.freeze({
  settings: '_settings.json',
  manifest: '_manifest.jsonl',
  log: '_encode.log',
  lock: '_lock',
  stop: 'STOP',
  colours: '_colours.json',
});

export const sha1 = (buf) => createHash('sha1').update(buf).digest('hex');
export const pad = (n) => String(n).padStart(3, '0');

/** Encoded name of a dropped file: named by content, so renaming never re-encodes. */
export const sourceKey = (srcSha1) => `in-${srcSha1.slice(0, 16)}`;

/** Public names inside stills/<id>/. */
export const fullName = (frame) => `${pad(frame)}.avif`;
export const thumbName = (frame) => `${pad(frame)}-${THUMB_EDGE}.avif`;

/** Read a JSON-lines file, skipping lines that do not parse (a torn last line). */
export function parseJsonl(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // torn line after a hard kill: ignored, its work is redone
    }
  }
  return out;
}
