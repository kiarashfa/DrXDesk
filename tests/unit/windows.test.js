// Windows specifics not covered elsewhere: film titles with accents, quotes, "|" and a
// time-like "2:22" reach git as one exact argument (no shell, no quoting by hand); the
// encoder child process and the publisher work in folders whose names have spaces and
// non-ASCII letters; renames retry while another program holds the file.

import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, promises as fsp, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { DESK_ROOT } from '../../src/core/config.js';
import { createGit } from '../../src/core/git.js';
import { renameWithRetry } from '../../src/core/fsx.js';
import { messageOf } from '../../src/core/release.js';
import { publishFrames } from '../../src/pipeline/publish.js';
import { sha1 } from '../../src/pipeline/settings.js';

let tmp;
afterEach(() => tmp && rmSync(tmp, { recursive: true, force: true }));

describe('Windows specifics', () => {
  it('passes titles with accents, quotes, "|" and "2:22" to git as one exact argument', async () => {
    const calls = [];
    const exec = async (args) => (calls.push(args), { code: 0, stdout: '', stderr: '' });
    const git = createGit({ cwd: '/repo', exec, env: { DRXDESK_ALLOW_GIT_WRITE: '1' } });
    const msg = messageOf({
      title: 'Update ratings',
      details: '- Add: Amélie (2001)\n- Add: "2:22" (2017)\n- Add: Tom & Jerry | The Movie (1992)',
      on: true,
    });
    await git.commit(msg, ['data/ratings.json'], { allowed: ['data/ratings.json'] });
    const args = calls[0];
    expect(args[args.indexOf('-m') + 1]).toBe(
      'Update ratings\n\n- Add: Amélie (2001)\n- Add: "2:22" (2017)\n- Add: Tom & Jerry | The Movie (1992)',
    );
  });

  it('encodes and publishes in folders with spaces and non-ASCII names', async () => {
    tmp = mkdtempSync(path.join(tmpdir(), 'drxdesk win '));
    const uploads = path.join(tmp, 'Dr X Ünïcode uploads');
    const media = path.join(tmp, 'Média folder');
    const dir = path.join(uploads, '42');
    await fsp.mkdir(dir, { recursive: true });
    const buf = await sharp({
      create: { width: 320, height: 134, channels: 3, background: { r: 200, g: 40, b: 90 } },
    })
      .png()
      .toBuffer();
    const name = `${sha1(buf).slice(0, 16)}.png`;
    writeFileSync(path.join(dir, name), buf);
    writeFileSync(
      path.join(dir, 'index.json'),
      JSON.stringify([
        { file: name, original: 'Amélie à 2.png', sha1: sha1(buf), bytes: buf.length },
      ]),
    );
    const encoded = path.join(media, 'encoded');
    const r = spawnSync(
      process.execPath,
      [
        path.join(DESK_ROOT, 'src', 'pipeline', 'encode-cli.js'),
        '--encoded',
        encoded,
        '--uploads',
        uploads,
        '--ids',
        '42',
      ],
      { encoding: 'utf8' },
    );
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/verify: 2 intact/);
    const res = await publishFrames({
      mediaDir: media,
      encodedDir: encoded,
      films: [
        { id: 42, sources: [{ file: name, srcSha1: sha1(buf), slot: 0, title: 'Scène à Paris' }] },
      ],
    });
    expect(res.copied).toBe(2);
    const index = JSON.parse(await fsp.readFile(path.join(media, 'stills.json'), 'utf8'));
    expect(index.films['42'].scenes).toEqual(['Scène à Paris']);
  }, 60_000);

  it('retries a rename while the target is busy, then gives a clear error', async () => {
    let n = 0;
    const busy = async () => {
      n++;
      if (n < 3) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    };
    await renameWithRetry('a', 'b', { rename: busy, delayMs: 1 });
    expect(n).toBe(3);
    const always = async () => {
      throw Object.assign(new Error('locked'), { code: 'EPERM' });
    };
    await expect(
      renameWithRetry('a', 'b', { rename: always, delayMs: 1, attempts: 3 }),
    ).rejects.toThrow();
  });
});
