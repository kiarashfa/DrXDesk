// Request checks for a local server that can run commands. Any web page the browser
// visits can send requests to 127.0.0.1, so every request is treated as hostile until
// it passes these checks:
//
//   Host     must be 127.0.0.1:<port> or localhost:<port> (stops DNS rebinding)
//   Origin   on every POST, must equal this server's own origin (stops cross-origin writes)
//   Sec-Fetch-Site, when sent, must be same-origin or none (pages on other localhost
//            ports count as "same-site", so SameSite cookies alone do not stop them)
//   Cookie   every API call needs the auth cookie, which is set only by exchanging the
//            one-time launch token
//
// No CORS headers are ever sent, so other origins cannot read any response.

import { randomBytes, timingSafeEqual } from 'node:crypto';

export const COOKIE_PREFIX = 'drxdesk_auth_';

/** Content Security Policy for the app's HTML. */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: https://image.tmdb.org https://kiarashfa.github.io",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** Headers on every response. */
export const BASE_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
});

const random = () => randomBytes(32).toString('base64url');

function same(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Parse a Cookie header into a map (first value wins). */
export function parseCookies(header) {
  const out = new Map();
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k && !out.has(k)) out.set(k, part.slice(i + 1).trim());
  }
  return out;
}

/**
 * Per-launch secrets and the checks that use them.
 * @param {{ port: number }} opts
 */
export function createGuard({ port }) {
  let token = random(); // one-time, opened by the launcher
  const secret = random(); // cookie value for this launch
  const cookieName = `${COOKIE_PREFIX}${port}`;
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  return {
    port,
    cookieName,
    /** The launch token, for the URL the launcher opens. Null once used. */
    token: () => token,

    /** Host header check. Returns the accepted host or null. */
    host(req) {
      const h = String(req.headers.host ?? '').toLowerCase();
      return hosts.has(h) ? h : null;
    },

    /** Origin check for requests that change anything. */
    origin(req, host) {
      const o = req.headers.origin;
      return typeof o === 'string' && o === `http://${host}`;
    },

    /** Fetch metadata check: only same-origin requests or direct navigation. */
    fetchSite(req) {
      const s = req.headers['sec-fetch-site'];
      return s === undefined || s === 'same-origin' || s === 'none';
    },

    /** True when the request carries this launch's auth cookie. */
    authed(req) {
      const v = parseCookies(req.headers.cookie).get(cookieName);
      return v !== undefined && same(v, secret);
    },

    /**
     * Exchange the launch token for the cookie. The token works once.
     * Returns the Set-Cookie value, or null for a wrong or used token.
     */
    exchange(t) {
      if (!token || typeof t !== 'string' || !same(t, token)) return null;
      token = null;
      return `${cookieName}=${secret}; HttpOnly; SameSite=Strict; Path=/`;
    },
  };
}
