// Local configuration, stored in data/config.local.json (gitignored) and created with
// defaults on first run. Repo paths are stored relative to the DrXDesk folder so the
// file stays valid when the three sibling checkouts move together.

import { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from './fsx.js';

/** The DrXDesk folder (two levels above this file). */
export const DESK_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const CONFIG_FILE = 'config.local.json';

export const DEFAULTS = Object.freeze({
  ratesRepo: '../DrXRates',
  mediaRepo: '../DrXMedia',
  port: 4350,
});

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

function validate(raw, file) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError(`${file} must hold a JSON object`);
  }
  const cfg = { ...DEFAULTS, ...raw };
  for (const key of ['ratesRepo', 'mediaRepo']) {
    if (typeof cfg[key] !== 'string' || cfg[key].trim() === '') {
      throw new ConfigError(`${file}: "${key}" must be a non-empty path`);
    }
  }
  if (!Number.isInteger(cfg.port) || cfg.port < 1024 || cfg.port > 65535) {
    throw new ConfigError(`${file}: "port" must be an integer from 1024 to 65535`);
  }
  const unknown = Object.keys(raw).filter((k) => !(k in DEFAULTS));
  return { cfg, unknown };
}

/**
 * Load the config, creating it with defaults when missing. A file that exists but
 * cannot be parsed is reported and left untouched.
 * @param {{ root?: string }} [opts] DrXDesk folder (tests pass a temp folder)
 * @returns {Promise<{ root: string, dataDir: string, file: string, created: boolean,
 *   ratesRepo: string, mediaRepo: string, port: number, unknownKeys: string[] }>}
 */
export async function loadConfig({ root = DESK_ROOT } = {}) {
  const dataDir = path.join(root, 'data');
  const file = path.join(dataDir, CONFIG_FILE);
  let raw;
  let created = false;
  try {
    raw = await fsp.readFile(file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  let parsed;
  if (raw === undefined) {
    parsed = { ...DEFAULTS };
    await writeFileAtomic(file, JSON.stringify(parsed, null, 2) + '\n');
    created = true;
  } else {
    try {
      // A byte order mark (U+FEFF) from some Windows editors is not JSON; drop it.
      parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
    } catch (e) {
      throw new ConfigError(`${CONFIG_FILE} is not valid JSON (${e.message}); fix or delete it`);
    }
  }
  const { cfg, unknown } = validate(parsed, CONFIG_FILE);
  return {
    root,
    dataDir,
    file,
    created,
    ratesRepo: path.resolve(root, cfg.ratesRepo),
    mediaRepo: path.resolve(root, cfg.mediaRepo),
    port: cfg.port,
    unknownKeys: unknown,
  };
}

/**
 * Confirm both repo paths point at the expected checkouts by looking for a file each
 * one is known to contain. Returns human-readable problems (empty when all is well).
 * @param {{ ratesRepo: string, mediaRepo: string }} cfg
 */
export function checkRepos(cfg) {
  const problems = [];
  const expect = [
    ['ratesRepo', cfg.ratesRepo, 'shared/rating-meta.mjs'],
    ['mediaRepo', cfg.mediaRepo, 'stills.json'],
  ];
  for (const [key, dir, marker] of expect) {
    if (!existsSync(dir)) problems.push(`${key}: folder not found (${dir})`);
    else if (!existsSync(path.join(dir, marker))) {
      problems.push(`${key}: ${dir} does not look right (missing ${marker})`);
    }
  }
  return problems;
}
