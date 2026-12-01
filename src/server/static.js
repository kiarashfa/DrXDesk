// Serves the built UI (dist/). Paths are resolved inside the folder and anything that
// would leave it is refused. Hashed assets are cached; the HTML is not.

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { BASE_HEADERS, CSP } from './security.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json; charset=utf-8',
};

/**
 * Resolve a URL path to a file inside `root`, or null when it is not allowed.
 * @param {string} root absolute folder
 * @param {string} urlPath the request path (already without query)
 */
export function resolveStatic(root, urlPath) {
  let p;
  try {
    p = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (p.includes('\0') || p.includes('\\')) return null;
  if (p === '/' || p === '') p = '/index.html';
  const segs = p.split('/').filter(Boolean);
  if (segs.some((s) => s === '..' || s === '.' || s.startsWith('.'))) return null;
  const file = path.resolve(root, ...segs);
  const base = path.resolve(root);
  if (file !== base && !file.startsWith(base + path.sep)) return null;
  return file;
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {string} root
 * @param {string} urlPath
 */
export async function serveStatic(req, res, root, urlPath) {
  const file = resolveStatic(root, urlPath);
  const notFound = () => {
    res.writeHead(404, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  };
  if (!file) return notFound();
  let body;
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) return notFound();
    body = await fsp.readFile(file);
  } catch {
    return notFound();
  }
  const ext = path.extname(file).toLowerCase();
  const isHtml = ext === '.html';
  res.writeHead(200, {
    ...BASE_HEADERS,
    'Content-Type': TYPES[ext] ?? 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': isHtml
      ? 'no-store'
      : urlPath.startsWith('/assets/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    ...(isHtml ? { 'Content-Security-Policy': CSP } : {}),
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}
