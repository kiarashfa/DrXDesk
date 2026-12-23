// Frames pipeline: encoder (resume, verify, dedupe, frozen settings, lock, STOP, a hard
// kill mid-encode), groups manifest, numbering and publish (idempotent, never replace,
// crash at each write step converges). Everything runs in temp folders.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, promises as fsp, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { DESK_ROOT } from '../../src/core/config.js';
import {
  EncodeError,
  dropDamaged,
  encodeSources,
  readManifest,
  requestStop,
  verifyEncoded,
} from '../../src/pipeline/encode.js';
import { dhash, ham, NEAR, nearPairs, toHex } from '../../src/pipeline/dhash.js';
import {
  GroupsError,
  cleanTitle,
  defaultGroups,
  frameOrder,
  reconcileGroups,
  validateGroups,
} from '../../src/pipeline/groups.js';
import {
  PublishError,
  planFilm,
  publishFrames,
  readLedger,
  updateLandingCounts,
} from '../../src/pipeline/publish.js';
import { FILES, SETTINGS, parseJsonl, sha1, sourceKey } from '../../src/pipeline/settings.js';

let tmp;
beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'drxdesk-pipe-'));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

/** A distinct test image: a coloured field with a circle at a seed-dependent spot. */
async function makeImage(file, seed, { width = 320, height = 134, format = 'png' } = {}) {
  const cx = 40 + ((seed * 53) % (width - 80));
  const cy = 30 + ((seed * 29) % (height - 60));
  const svg = `<svg width="${width}" height="${height}"><rect width="100%" height="100%" fill="rgb(${(seed * 70) % 255},${(seed * 40 + 60) % 255},${200 - ((seed * 30) % 150)})"/><circle cx="${cx}" cy="${cy}" r="${Math.round(height / 4)}" fill="#fff"/><rect x="${(seed * 17) % width}" y="5" width="30" height="${height - 10}" fill="#222"/></svg>`;
  await sharp(Buffer.from(svg))[format]().toFile(file);
  const buf = await fsp.readFile(file);
  return { file, srcSha1: sha1(buf), key: sourceKey(sha1(buf)) };
}

async function makeSources(n, { dir = path.join(tmp, 'src'), ...opts } = {}) {
  await fsp.mkdir(dir, { recursive: true });
  const out = [];
  for (let i = 0; i < n; i++) {
    const img = await makeImage(path.join(dir, `f${i + 1}.png`), i + 1, opts);
    out.push({ ...img, src: `t/${i + 1}` });
  }
  return out;
}

const manifestLines = async (enc) =>
  parseJsonl(await fsp.readFile(path.join(enc, FILES.manifest), 'utf8'));

describe('groups manifest', () => {
  const files = ['a.png', 'b.png', 'c.png', 'd.png', 'e.png'];

  it('accepts groups of 1, 2 and 4 frames', () => {
    const g = validateGroups(
      {
        lead: null,
        groups: [
          { title: 'One', files: ['a.png'] },
          { files: ['b.png', 'c.png'] },
          { title: null, files: ['d.png', 'e.png'] },
        ],
      },
      files,
    );
    expect(g.groups.map((x) => x.files.length)).toEqual([1, 2, 2]);
    const four = validateGroups(
      { lead: 'a.png', groups: [{ files: ['b.png', 'c.png', 'd.png', 'e.png'] }] },
      files,
    );
    expect(four.groups[0].files).toHaveLength(4);
  });

  it('rejects a five-frame group, empty groups and misplaced files', () => {
    expect(() => validateGroups({ groups: [{ files }] }, files)).toThrow(/1 to 4/);
    expect(() =>
      validateGroups({ groups: [{ files: [] }, { files: ['a.png'] }] }, ['a.png']),
    ).toThrow(GroupsError);
    expect(() =>
      validateGroups({ lead: 'a.png', groups: [{ files: ['a.png'] }] }, ['a.png']),
    ).toThrow(/twice/);
    expect(() => validateGroups({ groups: [{ files: ['zzz.png'] }] }, ['a.png'])).toThrow(
      /Unknown file/,
    );
    expect(() => validateGroups({ groups: [{ files: ['a.png'] }] }, ['a.png', 'b.png'])).toThrow(
      /not placed/,
    );
    expect(() => validateGroups({ groups: [], extra: 1 }, [])).toThrow(/Unknown field/);
  });

  it('cleans titles, orders frames and keeps the default of fours', () => {
    expect(cleanTitle('  The   end #DrX_Film\n')).toBe('The end');
    expect(cleanTitle('#only')).toBe(null);
    expect(defaultGroups(files).groups.map((g) => g.files.length)).toEqual([4, 1]);
    const order = frameOrder({
      lead: 'e.png',
      groups: [
        { title: 'x', files: ['a.png', 'b.png'] },
        { title: null, files: ['c.png'] },
      ],
    });
    expect(order.map((o) => [o.file, o.slot, o.title])).toEqual([
      ['e.png', 0, null],
      ['a.png', 1, 'x'],
      ['b.png', 1, 'x'],
      ['c.png', 2, null],
    ]);
  });

  it('reconciles a saved manifest with removed and added uploads', () => {
    const r = reconcileGroups(
      { lead: 'gone.png', groups: [{ title: 'T', files: ['a.png', 'gone.png'] }] },
      ['a.png', 'b.png', 'c.png'],
    );
    expect(r).toEqual({
      lead: null,
      groups: [
        { title: 'T', files: ['a.png'] },
        { title: null, files: ['b.png', 'c.png'] },
      ],
    });
  });
});

describe('encoder', () => {
  it('encodes each source once and records the commit line after the file', async () => {
    const enc = path.join(tmp, 'enc');
    const sources = await makeSources(3);
    const r = await encodeSources({ encodedDir: enc, sources, workers: 2 });
    expect(r).toMatchObject({ done: 6, total: 6, failed: 0, stopped: false });
    const lines = await manifestLines(enc);
    expect(lines).toHaveLength(6);
    for (const l of lines) {
      const buf = await fsp.readFile(path.join(enc, l.kind, `${l.key}.avif`));
      expect(buf.length).toBe(l.bytes);
      expect(sha1(buf)).toBe(l.sha1);
      expect(l.enc).toMatch(/^sharp \S+ \/ libheif \S+ \/ aom \S+$/);
    }
    const settings = JSON.parse(await fsp.readFile(path.join(enc, FILES.settings), 'utf8'));
    expect(settings).toEqual(JSON.parse(JSON.stringify(SETTINGS)));
    expect(existsSync(path.join(enc, FILES.lock))).toBe(false);
  });

  it('never upscales: the long edge stays within each kind', async () => {
    const enc = path.join(tmp, 'enc');
    const [small] = await makeSources(1);
    const [big] = await makeSources(1, {
      dir: path.join(tmp, 'big'),
      width: 2400,
      height: 1000,
    });
    await encodeSources({ encodedDir: enc, sources: [small, { ...big, src: 'big' }] });
    const full = await readManifest(enc, 'full');
    const thumb = await readManifest(enc, 'thumb');
    expect([full.get(small.key).w, full.get(small.key).h]).toEqual([320, 134]);
    expect(full.get(big.key).w).toBe(1920);
    expect(thumb.get(big.key).w).toBe(640);
    expect(thumb.get(small.key).w).toBe(320);
  });

  it('treats the same file twice and a renamed copy as one source (no re-encode)', async () => {
    const enc = path.join(tmp, 'enc');
    const [a] = await makeSources(1);
    const renamed = path.join(tmp, 'renamed-copy.png');
    await fsp.copyFile(a.file, renamed);
    const first = await encodeSources({
      encodedDir: enc,
      sources: [a, a, { ...a, file: renamed, src: 'other/name.png' }],
    });
    expect(first.total).toBe(2); // one source, two kinds
    const second = await encodeSources({
      encodedDir: enc,
      sources: [{ ...a, file: renamed, src: 'renamed.png' }],
    });
    expect(second).toMatchObject({ done: 2, total: 2 });
    expect(await manifestLines(enc)).toHaveLength(2);
  });

  it('refuses a folder started with other settings', async () => {
    const enc = path.join(tmp, 'enc');
    await fsp.mkdir(enc, { recursive: true });
    await fsp.writeFile(
      path.join(enc, FILES.settings),
      JSON.stringify({ full: { ...SETTINGS.full, quality: 50 } }),
    );
    const sources = await makeSources(1);
    await expect(encodeSources({ encodedDir: enc, sources })).rejects.toMatchObject({
      code: 'settings',
    });
    expect(existsSync(path.join(enc, FILES.lock))).toBe(false);
  });

  it('refuses while another live encoder holds the lock, takes over a stale one', async () => {
    const enc = path.join(tmp, 'enc');
    await fsp.mkdir(enc, { recursive: true });
    const sources = await makeSources(1);
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    try {
      await fsp.writeFile(path.join(enc, FILES.lock), String(other.pid));
      await expect(encodeSources({ encodedDir: enc, sources })).rejects.toBeInstanceOf(EncodeError);
    } finally {
      other.kill('SIGKILL');
    }
    await new Promise((r) => other.on('exit', r));
    const r = await encodeSources({ encodedDir: enc, sources });
    expect(r.done).toBe(2);
  });

  it('stops on STOP after the files in progress and resumes later', async () => {
    const enc = path.join(tmp, 'enc');
    const sources = await makeSources(6);
    let first = null;
    const r = await encodeSources({
      encodedDir: enc,
      sources,
      workers: 1,
      onEvent: async (e) => {
        if (e.type === 'file' && !first) {
          first = e;
          await requestStop(enc);
        }
      },
    });
    expect(r.stopped).toBe(true);
    expect(r.done).toBeGreaterThanOrEqual(1);
    expect(r.done).toBeLessThan(12);
    expect(existsSync(path.join(enc, FILES.stop))).toBe(false);
    const again = await encodeSources({ encodedDir: enc, sources });
    expect(again).toMatchObject({ stopped: false, done: 12, total: 12 });
    expect(await manifestLines(enc)).toHaveLength(12);
  });

  it('verify catches a damaged output; dropping it makes the next run redo it', async () => {
    const enc = path.join(tmp, 'enc');
    const sources = await makeSources(2);
    await encodeSources({ encodedDir: enc, sources });
    const keys = sources.map((s) => s.key);
    expect((await verifyEncoded({ encodedDir: enc, keys })).ok).toBe(4);
    // Same size, one byte changed: the quick resume check passes, verify does not.
    const p = path.join(enc, 'full', `${keys[0]}.avif`);
    const buf = await fsp.readFile(p);
    buf[buf.length - 10] ^= 0xff;
    await fsp.writeFile(p, buf);
    const v = await verifyEncoded({ encodedDir: enc, keys });
    expect(v.bad).toEqual([{ key: keys[0], kind: 'full', problem: 'size or hash differs' }]);
    await dropDamaged(enc, v.bad);
    let todo = null;
    await encodeSources({
      encodedDir: enc,
      sources,
      onEvent: (e) => e.type === 'start' && (todo = e.todo),
    });
    expect(todo).toBe(1); // only that file was redone
    expect((await verifyEncoded({ encodedDir: enc, keys })).bad).toEqual([]);
  });

  it('a torn manifest line does not swallow the next record', async () => {
    const enc = path.join(tmp, 'enc');
    const sources = await makeSources(2);
    await encodeSources({ encodedDir: enc, sources: [sources[0]] });
    await fsp.appendFile(path.join(enc, FILES.manifest), '{"kind":"full","key":"in-tor');
    await encodeSources({ encodedDir: enc, sources });
    const lines = await manifestLines(enc);
    expect(lines.filter((l) => l.key === sources[1].key)).toHaveLength(2);
  });

  it('survives a hard kill mid-encode and resumes to a verified result', async () => {
    const uploads = path.join(tmp, 'uploads');
    const enc = path.join(tmp, 'enc');
    const id = 603;
    const dir = path.join(uploads, String(id));
    await fsp.mkdir(dir, { recursive: true });
    const index = [];
    for (let i = 0; i < 10; i++) {
      const tmpFile = path.join(tmp, `k${i}.png`);
      const img = await makeImage(tmpFile, i + 3, { width: 1600, height: 670 });
      const name = `${img.srcSha1.slice(0, 16)}.png`;
      await fsp.rename(tmpFile, path.join(dir, name));
      index.push({ file: name, original: `k${i}.png`, sha1: img.srcSha1, bytes: 1 });
    }
    await fsp.writeFile(path.join(dir, 'index.json'), JSON.stringify(index));
    const cli = path.join(DESK_ROOT, 'src', 'pipeline', 'encode-cli.js');
    const argv = [
      cli,
      '--encoded',
      enc,
      '--uploads',
      uploads,
      '--ids',
      String(id),
      '--workers',
      '2',
    ];

    const child = spawn(process.execPath, argv, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    const killed = await new Promise((resolve) => {
      const timer = setInterval(() => {
        const n = (out.match(/^progress \d+\/\d+ (full|thumb) /gm) ?? []).length;
        if (n >= 2) {
          clearInterval(timer);
          child.kill('SIGKILL');
          resolve(true);
        }
      }, 20);
      child.on('exit', () => {
        clearInterval(timer);
        resolve(false);
      });
    });
    await new Promise((r) => (child.exitCode !== null ? r() : child.on('exit', r)));
    expect(killed).toBe(true);
    const partial = await manifestLines(enc);
    expect(partial.length).toBeGreaterThanOrEqual(2);
    expect(partial.length).toBeLessThan(20);
    expect(existsSync(path.join(enc, FILES.lock))).toBe(true); // left behind by the kill

    const resumed = spawn(process.execPath, argv, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out2 = '';
    resumed.stdout.on('data', (c) => (out2 += c));
    const code = await new Promise((r) => resumed.on('exit', r));
    expect(code).toBe(0);
    expect(out2).toMatch(/verify: 20 intact, 0 not encoded, 0 damaged/);
    const lines = await manifestLines(enc);
    const keysPerKind = (k) => new Set(lines.filter((l) => l.kind === k).map((l) => l.key)).size;
    expect(keysPerKind('full')).toBe(10);
    expect(keysPerKind('thumb')).toBe(10);
    for (const kind of ['full', 'thumb']) {
      expect((await fsp.readdir(path.join(enc, kind))).some((f) => f.endsWith('.part'))).toBe(
        false,
      );
    }
    expect(existsSync(path.join(enc, FILES.lock))).toBe(false);
  }, 60_000);
});

describe('near-duplicate hash', () => {
  it('finds the same frame with letterbox bars, not a different frame', async () => {
    const a = await makeImage(path.join(tmp, 'a.png'), 4, { width: 640, height: 268 });
    const b = await makeImage(path.join(tmp, 'b.png'), 9, { width: 640, height: 268 });
    const boxed = path.join(tmp, 'boxed.png');
    await sharp(a.file)
      .extend({ top: 46, bottom: 46, background: '#000' })
      .jpeg({ quality: 70 })
      .toFile(boxed);
    const [ha, hb, hx] = await Promise.all([dhash(a.file), dhash(b.file), dhash(boxed)]);
    expect(ham(ha, hx)).toBeLessThanOrEqual(NEAR);
    expect(ham(ha, hb)).toBeGreaterThan(NEAR);
    const pairs = nearPairs(
      [
        { name: 'a', hash: toHex(ha) },
        { name: 'b', hash: toHex(hb) },
      ],
      [{ name: '#7', hash: toHex(hx) }],
    );
    expect(pairs.map((p) => [p.a, p.b, !!p.published])).toEqual([['a', '#7', true]]);
  });
});

describe('numbering and publish', () => {
  async function fixture(n = 3, { seed = 0 } = {}) {
    const media = path.join(tmp, 'media');
    const enc = path.join(media, 'encoded');
    await fsp.mkdir(media, { recursive: true });
    const dir = path.join(tmp, `src${seed}`);
    await fsp.mkdir(dir, { recursive: true });
    const sources = [];
    for (let i = 0; i < n; i++) {
      const img = await makeImage(path.join(dir, `s${i}.png`), seed * 10 + i + 1);
      sources.push({ ...img, src: `s/${seed}/${i}` });
    }
    await encodeSources({ encodedDir: enc, sources });
    return { media, enc, sources };
  }
  const asSources = (list, slots, titles = []) =>
    list.map((s, i) => ({
      file: path.basename(s.file),
      srcSha1: s.srcSha1,
      slot: slots[i],
      title: titles[slots[i]] ?? null,
    }));
  const readIndexJson = async (media) =>
    JSON.parse(await fsp.readFile(path.join(media, 'stills.json'), 'utf8'));

  it('publishes a new film with a lead and titled groups, then is a no-op', async () => {
    const { media, enc, sources } = await fixture(4);
    const films = [{ id: 77, sources: asSources(sources, [0, 1, 1, 2], [null, 'The chase']) }];
    const r = await publishFrames({ mediaDir: media, encodedDir: enc, films, today: '2026-12-01' });
    expect(r).toMatchObject({ copied: 8, ledgerAdded: 4, changed: true, problems: [] });
    const text = await fsp.readFile(path.join(media, 'stills.json'), 'utf8');
    const idx = JSON.parse(text);
    expect(JSON.stringify(idx)).toBe(text); // compact, like the existing index
    expect(Object.keys(idx)).toEqual(['version', 'updated', 'thumbEdge', 'paths', 'films']);
    expect(idx.updated).toBe('2026-12-01');
    expect(idx.films['77'].scenes).toEqual(['The chase']);
    expect(idx.films['77'].frames.map((f) => [f[0], f[4], f[5]])).toEqual([
      [1, 0, -1],
      [2, 1, 0],
      [3, 1, 0],
      [4, 2, -1],
    ]);
    for (const f of idx.films['77'].frames) expect(f[3]).toMatch(/^[0-9a-f]{6}$/);
    expect(await fsp.readdir(path.join(media, 'stills', '77'))).toEqual([
      '001-640.avif',
      '001.avif',
      '002-640.avif',
      '002.avif',
      '003-640.avif',
      '003.avif',
      '004-640.avif',
      '004.avif',
    ]);
    const again = await publishFrames({ mediaDir: media, encodedDir: enc, films });
    expect(again).toMatchObject({ copied: 0, ledgerAdded: 0, changed: false });
    expect(await fsp.readFile(path.join(media, 'stills.json'), 'utf8')).toBe(text);
    expect(await readLedger(media)).toHaveLength(4);
  });

  it('appends to a film with frames: numbers and groups continue, the lead stays', async () => {
    const { media, enc, sources } = await fixture(5);
    const first = sources.slice(0, 2);
    await publishFrames({
      mediaDir: media,
      encodedDir: enc,
      films: [{ id: 5, sources: asSources(first, [0, 1], [null, 'Old']) }],
    });
    const later = sources.slice(2);
    const plan = planFilm({
      id: 5,
      sources: asSources(later, [0, 0, 1], ['New', 'Old']),
      ledger: await readLedger(media),
      index: await readIndexJson(media),
    });
    expect(plan.leadKept).toBe(true);
    expect(plan.frames.map((f) => [f.frame, f.group, f.state])).toEqual([
      [3, 2, 'new'],
      [4, 2, 'new'],
      [5, 3, 'new'],
    ]);
    await publishFrames({
      mediaDir: media,
      encodedDir: enc,
      films: [{ id: 5, sources: asSources(later, [0, 0, 1], ['New', 'Old']) }],
    });
    const film = (await readIndexJson(media)).films['5'];
    expect(film.scenes).toEqual(['Old', 'New']);
    expect(film.frames.map((f) => [f[0], f[4], f[5]])).toEqual([
      [1, 0, -1],
      [2, 1, 0],
      [3, 2, 1],
      [4, 2, 1],
      [5, 3, 0],
    ]);
  });

  it('skips exact duplicates and sources published for another film', async () => {
    const { media, enc, sources } = await fixture(2);
    await publishFrames({
      mediaDir: media,
      encodedDir: enc,
      films: [{ id: 1, sources: asSources([sources[0]], [0]) }],
    });
    const plan = planFilm({
      id: 2,
      sources: asSources([sources[0], sources[1], sources[1]], [0, 0, 0]),
      ledger: await readLedger(media),
      index: await readIndexJson(media),
    });
    expect(plan.conflicts[0]).toMatch(/already published as 1\/001/);
    expect(plan.duplicates).toHaveLength(1);
    expect(plan.frames.map((f) => f.frame)).toEqual([1]);
  });

  it('never replaces a published file and then writes nothing at all', async () => {
    const { media, enc, sources } = await fixture(2);
    await fsp.mkdir(path.join(media, 'stills', '9'), { recursive: true });
    await fsp.writeFile(path.join(media, 'stills', '9', '002.avif'), 'other bytes');
    const films = [{ id: 9, sources: asSources(sources, [0, 0]) }];
    const dry = await publishFrames({ mediaDir: media, encodedDir: enc, films, dry: true });
    expect(dry.problems[0]).toMatch(/never replaced/);
    await expect(publishFrames({ mediaDir: media, encodedDir: enc, films })).rejects.toBeInstanceOf(
      PublishError,
    );
    expect(existsSync(path.join(media, 'stills.json'))).toBe(false);
    expect(existsSync(path.join(media, 'stills-ledger.jsonl'))).toBe(false);
    expect(await fsp.readdir(path.join(media, 'stills', '9'))).toEqual(['002.avif']);
  });

  it('refuses frames that are not encoded yet', async () => {
    const { media, enc } = await fixture(1);
    const stray = await makeImage(path.join(tmp, 'stray.png'), 99);
    const r = await publishFrames({
      mediaDir: media,
      encodedDir: enc,
      films: [{ id: 3, sources: asSources([stray], [0]) }],
      dry: true,
    });
    expect(r.problems[0]).toMatch(/not encoded \(full and thumb\)/);
  });

  for (const step of ['mid-copy', 'after-copy', 'after-ledger', 'after-index']) {
    it(`a crash at ${step} converges on a rerun`, async () => {
      const { media, enc, sources } = await fixture(3, { seed: 2 });
      await fsp.writeFile(path.join(media, 'index.html'), '<p>1 still frames from 1 films</p>\n');
      const films = [{ id: 44, sources: asSources(sources, [0, 1, 1], [null, 'Scene']) }];
      let fired = false;
      const hooks = {
        at: (s) => {
          if (s === step && !fired) {
            fired = true;
            throw new Error('simulated crash');
          }
        },
      };
      await expect(
        publishFrames({ mediaDir: media, encodedDir: enc, films, hooks, today: '2026-12-01' }),
      ).rejects.toThrow('simulated crash');
      await publishFrames({ mediaDir: media, encodedDir: enc, films, today: '2026-12-01' });
      const idx = await readIndexJson(media);
      expect(idx.films['44'].frames.map((f) => [f[0], f[4], f[5]])).toEqual([
        [1, 0, -1],
        [2, 1, 0],
        [3, 1, 0],
      ]);
      expect((await readLedger(media)).map((r) => r.frame)).toEqual([1, 2, 3]);
      const names = await fsp.readdir(path.join(media, 'stills', '44'));
      expect(names.filter((n) => n.endsWith('.part'))).toEqual([]);
      expect(names).toHaveLength(6);
      expect(await fsp.readFile(path.join(media, 'index.html'), 'utf8')).toContain(
        '3 still frames from 1 films',
      );
      const again = await publishFrames({ mediaDir: media, encodedDir: enc, films });
      expect(again).toMatchObject({ copied: 0, ledgerAdded: 0, changed: false });
    });
  }

  it('updates the landing page counts only when the sentence is there', async () => {
    const media = path.join(tmp, 'm');
    await fsp.mkdir(media);
    const index = { films: { 1: { frames: [[1], [2]] }, 2: { frames: [[1]] } } };
    expect(await updateLandingCounts(media, index)).toBe(false);
    await fsp.writeFile(path.join(media, 'index.html'), 'x 1,234 still frames from 9 films y');
    expect(await updateLandingCounts(media, index)).toBe(true);
    expect(await fsp.readFile(path.join(media, 'index.html'), 'utf8')).toBe(
      'x 3 still frames from 2 films y',
    );
    await fsp.writeFile(path.join(media, 'index.html'), 'no counts here');
    expect(await updateLandingCounts(media, index)).toBe(false);
  });
});
