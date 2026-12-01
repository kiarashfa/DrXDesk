// Small HTTP helpers: errors with a status, JSON responses, bounded JSON bodies.

import { BASE_HEADERS } from './security.js';

export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} message safe to show to the user
   */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Send JSON. API responses are never cached. */
export function sendJson(res, status, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    ...BASE_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(data),
    ...headers,
  });
  res.end(data);
}

/** Read a JSON body of at most `limit` bytes. An empty body is an empty object. */
export function readJson(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers['content-type'] ?? '');
    const len = Number(req.headers['content-length'] ?? 0);
    if (len > limit) return reject(new HttpError(413, 'Request body too large'));
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'Request body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (size === 0) return resolve({});
      if (!type.startsWith('application/json')) {
        return reject(new HttpError(415, 'Send JSON (application/json)'));
      }
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (v === null || typeof v !== 'object' || Array.isArray(v)) {
          return reject(new HttpError(400, 'Body must be a JSON object'));
        }
        resolve(v);
      } catch {
        reject(new HttpError(400, 'Body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

/** Send bytes (an image). Private to this browser; may be cached briefly. */
export function sendBytes(res, status, buf, type, { maxAge = 0 } = {}) {
  res.writeHead(status, {
    ...BASE_HEADERS,
    'Content-Type': type,
    'Cache-Control': maxAge ? `private, max-age=${maxAge}` : 'no-store',
    'Content-Length': buf.length,
  });
  res.end(buf);
}
