import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { run } from '../../src/core/proc.js';
import { writeFileAtomic, renameWithRetry } from '../../src/core/fsx.js';
import { loadConfig, checkRepos, ConfigError, DEFAULTS } from '../../src/core/config.js';
import { loadKeys, createKeys, KEY_NAMES } from '../../src/core/keys.js';

let tmp;
beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'drxdesk-test-'));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('proc.run', () => {
  it('passes arguments without a shell', async () => {
    const odd = 'a "quoted" & | > %PATH% $HOME; title: 2:22';
    const r = await run(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', odd]);
    expect(r).toMatchObject({ code: 0, stdout: odd, timedOut: false });
  });

  it('writes stdin and keeps UTF-8', async () => {
    const r = await run(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], {
      input: 'Amélie | Léon',
    });
    expect(r.stdout).toBe('Amélie | Léon');
  });

  it('kills the whole tree on timeout', async () => {
    const pidFile = path.join(tmp, 'grandchild.pid');
    const script = `
      const { spawn } = require('node:child_process');
      const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
      setInterval(() => {}, 1000);
    `;
    const r = await run(process.execPath, ['-e', script], { timeoutMs: 1500 });
    expect(r.timedOut).toBe(true);
    const gpid = Number(readFileSync(pidFile, 'utf8'));
    let gone = false;
    for (let i = 0; i < 40 && !gone; i++) {
      gone = !alive(gpid);
      if (!gone) await new Promise((res) => setTimeout(res, 100));
    }
    expect(gone).toBe(true);
  });

  it('rejects non-string arguments', async () => {
    await expect(run(process.execPath, ['-e', 1])).rejects.toThrow(TypeError);
  });
});

describe('fsx', () => {
  it('writes atomically and leaves no temp files', async () => {
    const f = path.join(tmp, 'sub', 'state.json');
    await writeFileAtomic(f, 'one\n');
    await writeFileAtomic(f, 'two\n');
    expect(readFileSync(f, 'utf8')).toBe('two\n');
    expect(readdirSync(path.dirname(f))).toEqual(['state.json']);
  });

  it('retries a busy rename, then succeeds', async () => {
    let n = 0;
    const rename = async () => {
      if (++n < 3) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    };
    await renameWithRetry('a', 'b', { rename, delayMs: 1 });
    expect(n).toBe(3);
  });

  it('gives up with a clear message and removes its temp file', async () => {
    const f = path.join(tmp, 'state.json');
    writeFileSync(f, 'old\n');
    const rename = async () => {
      throw Object.assign(new Error('perm'), { code: 'EPERM' });
    };
    await expect(writeFileAtomic(f, 'new\n', { rename, delayMs: 1 })).rejects.toThrow(
      /another program may have it open/,
    );
    expect(readFileSync(f, 'utf8')).toBe('old\n');
    expect(readdirSync(tmp)).toEqual(['state.json']);
  });

  it('does not retry other errors', async () => {
    let n = 0;
    const rename = async () => {
      n++;
      throw Object.assign(new Error('nope'), { code: 'ENOENT' });
    };
    await expect(renameWithRetry('a', 'b', { rename })).rejects.toThrow();
    expect(n).toBe(1);
  });
});

describe('config', () => {
  it('creates defaults on first run and resolves repos next to the desk folder', async () => {
    const root = path.join(tmp, 'DrXDesk');
    const c = await loadConfig({ root });
    expect(c.created).toBe(true);
    expect(c.port).toBe(DEFAULTS.port);
    expect(c.ratesRepo).toBe(path.join(tmp, 'DrXRates'));
    expect(c.mediaRepo).toBe(path.join(tmp, 'DrXMedia'));
    const saved = JSON.parse(readFileSync(path.join(root, 'data', 'config.local.json'), 'utf8'));
    expect(saved).toEqual({ ratesRepo: '../DrXRates', mediaRepo: '../DrXMedia', port: 4350 });
    const again = await loadConfig({ root });
    expect(again.created).toBe(false);
  });

  it('keeps the owner values and lists unknown keys', async () => {
    const root = path.join(tmp, 'desk');
    mkdirSync(path.join(root, 'data'), { recursive: true });
    writeFileSync(
      path.join(root, 'data', 'config.local.json'),
      String.fromCharCode(0xfeff) + JSON.stringify({ port: 5000, ratesRepo: 'rates', extra: 1 }),
    );
    const c = await loadConfig({ root });
    expect(c.port).toBe(5000);
    expect(c.ratesRepo).toBe(path.join(root, 'rates'));
    expect(c.mediaRepo).toBe(path.join(tmp, 'DrXMedia'));
    expect(c.unknownKeys).toEqual(['extra']);
  });

  it.each([
    ['{ not json', /not valid JSON/],
    ['[]', /JSON object/],
    ['{"port": 80}', /port/],
    ['{"port": "4350"}', /port/],
    ['{"ratesRepo": ""}', /ratesRepo/],
  ])('rejects %j and leaves the file untouched', async (text, re) => {
    const root = path.join(tmp, 'desk');
    const file = path.join(root, 'data', 'config.local.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    await expect(loadConfig({ root })).rejects.toThrow(re);
    await expect(loadConfig({ root })).rejects.toBeInstanceOf(ConfigError);
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('checks that the repos look right', () => {
    const rates = path.join(tmp, 'rates');
    const media = path.join(tmp, 'media');
    mkdirSync(path.join(rates, 'shared'), { recursive: true });
    mkdirSync(media);
    expect(checkRepos({ ratesRepo: rates, mediaRepo: path.join(tmp, 'none') })).toHaveLength(2);
    writeFileSync(path.join(rates, 'shared', 'rating-meta.mjs'), '');
    writeFileSync(path.join(media, 'stills.json'), '{}');
    expect(checkRepos({ ratesRepo: rates, mediaRepo: media })).toEqual([]);
  });
});

describe('keys', () => {
  const TOKEN = 'test-tmdb-token-0123456789';
  const OMDB = 'testomdb42';

  it('loads known keys only and never touches process.env', async () => {
    writeFileSync(
      path.join(tmp, '.env'),
      `# comment\nTMDB_TOKEN="${TOKEN}"\nOMDB_API_KEY=${OMDB}\nOTHER_SECRET=zzzzzzzz\n`,
    );
    const before = { ...process.env };
    const keys = await loadKeys(tmp);
    expect(process.env).toEqual(before);
    expect(keys.get('TMDB_TOKEN')).toBe(TOKEN);
    expect(keys.get('OMDB_API_KEY')).toBe(OMDB);
    expect(keys.has('OTHER_SECRET')).toBe(false);
    expect(keys.presence()).toEqual({ tmdb: true, omdb: true });
  });

  it('shows only presence when serialized or logged', async () => {
    const keys = createKeys({ TMDB_TOKEN: TOKEN, OMDB_API_KEY: OMDB });
    for (const s of [JSON.stringify(keys), inspect(keys), String(keys), `${keys}`]) {
      expect(s).not.toContain(TOKEN);
      expect(s).not.toContain(OMDB);
    }
    expect(JSON.parse(JSON.stringify({ keys }))).toEqual({ keys: { tmdb: true, omdb: true } });
  });

  it('redacts key values and URL credentials', () => {
    const keys = createKeys({ TMDB_TOKEN: TOKEN, OMDB_API_KEY: OMDB });
    const out = keys.redact(
      `GET https://www.omdbapi.com/?apikey=${OMDB} with Bearer ${TOKEN} via https://u:p@host/x`,
    );
    expect(out).not.toContain(OMDB);
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain('u:p@');
    expect(out).toContain('[redacted]');
  });

  it('missing .env means no keys', async () => {
    const keys = await loadKeys(path.join(tmp, 'nothing-here'));
    expect(keys.presence()).toEqual({ tmdb: false, omdb: false });
    expect(existsSync(path.join(tmp, 'nothing-here'))).toBe(false);
  });

  it('accepts either TMDB credential', () => {
    expect(createKeys({ TMDB_API_KEY: 'abcdef123' }).presence().tmdb).toBe(true);
    expect(KEY_NAMES).toEqual(['TMDB_TOKEN', 'TMDB_API_KEY', 'OMDB_API_KEY']);
  });
});
