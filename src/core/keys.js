// API keys, read from the ratings repo's .env at runtime.
//
// Values stay inside a closure: they are not copied to process.env (so child processes
// do not inherit them from DrXDesk), they never reach the browser, and serializing or
// logging the returned object shows only which keys are present.

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { inspect } from 'node:util';
import { parse } from 'dotenv';

export const KEY_NAMES = Object.freeze(['TMDB_TOKEN', 'TMDB_API_KEY', 'OMDB_API_KEY']);

const REDACTED = '[redacted]';

/** Credentials embedded in URLs, e.g. https://user:token@host/ */
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi;

/**
 * Replace credentials embedded in URLs (as git prints remote URLs in errors).
 * @param {unknown} text
 */
export function redactUrlCredentials(text) {
  return String(text ?? '').replace(URL_CREDENTIALS, `$1${REDACTED}@`);
}

/**
 * Load keys from `<ratesRepo>/.env`. A missing file means no keys, not an error.
 * @param {string} ratesRepo absolute path of the ratings repo
 */
export async function loadKeys(ratesRepo) {
  let text = '';
  try {
    text = await fsp.readFile(path.join(ratesRepo, '.env'), 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  return createKeys(parse(text));
}

/**
 * Wrap a parsed env object, keeping only the known key names.
 * @param {Record<string, string>} env
 */
export function createKeys(env) {
  const values = new Map();
  for (const name of KEY_NAMES) {
    const v = typeof env[name] === 'string' ? env[name].trim() : '';
    if (v) values.set(name, v);
  }
  // Longest first, so a value that contains another is replaced whole.
  const secrets = [...values.values()]
    .filter((v) => v.length >= 6)
    .sort((a, b) => b.length - a.length);

  const presence = () => ({
    tmdb: values.has('TMDB_TOKEN') || values.has('TMDB_API_KEY'),
    omdb: values.has('OMDB_API_KEY'),
  });

  const keys = {
    /** @param {string} name */
    has: (name) => values.has(name),
    /** @param {string} name */
    get: (name) => values.get(name),
    presence,
    /**
     * Remove every loaded key value and any URL credentials from a piece of text,
     * for logs and error messages.
     * @param {unknown} text
     */
    redact(text) {
      let s = String(text ?? '');
      for (const v of secrets) s = s.split(v).join(REDACTED);
      return redactUrlCredentials(s);
    },
    toJSON: presence,
    toString: () => '[keys]',
    [inspect.custom]: () => `Keys ${inspect(presence())}`,
  };
  return Object.freeze(keys);
}
