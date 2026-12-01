// Parity of the ported frames pipeline with the frame host's real data. Read-only for
// both repositories: anything written goes to a folder in the OS temp directory, which
// is removed at the end.
//
//   node scripts/frames-parity.mjs [--sample 20]
//
// (a) Planner and publisher in dry-run against the real ledger and stills.json: every
//     published frame keeps its number, nothing to copy, nothing to append, the index
//     text unchanged; every row's size and colour derive from the encode manifest as
//     the publisher derives them; every published file has the recorded bytes.
// (b) Re-encoding a spread of existing sources gives the recorded SHA-1, or else an
//     SSIM-Y of at least 0.99 against the stored file (reported per file).
// (c) A three-file sample film published into a copy of the index gets an entry of the
//     same shape as the existing films, and nothing else in the index changes.

import { existsSync, promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { loadConfig } from '../src/core/config.js';
import { encodeBuffer, encodeSources, readManifest } from '../src/pipeline/encode.js';
import { planFilm, publishFrames, readIndex, readLedger } from '../src/pipeline/publish.js';
import {
  ENC,
  FILES,
  fullName,
  parseJsonl,
  sha1,
  sourceKey,
  thumbName,
} from '../src/pipeline/settings.js';

const args = process.argv.slice(2);
const SAMPLE = Number(args.includes('--sample') ? args[args.indexOf('--sample') + 1] : 20);
const config = await loadConfig();
const media = config.mediaRepo;
const encoded = path.join(media, 'encoded');
let failures = 0;
const check = (ok, label) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}`);
  if (!ok) failures++;
};

console.log(`encoder here: ${ENC}`);

// ---------------------------------------------------------------- (a)
console.log('\n(a) dry-run against the real ledger and stills.json');
const { text, index } = await readIndex(media);
const ledger = await readLedger(media);
check(JSON.stringify(JSON.parse(text)) === text, 'stills.json re-serialises byte for byte');

const full = await readManifest(encoded, 'full');
const thumb = await readManifest(encoded, 'thumb');
const fullBySrc = new Map([...full.values()].map((r) => [r.srcSha1, r]));
const thumbBySrc = new Map([...thumb.values()].map((r) => [r.srcSha1, r]));
const colours = JSON.parse(await fsp.readFile(path.join(encoded, FILES.colours), 'utf8'));

// Sources of every published frame, in frame order, grouped as published.
const films = new Map();
for (const r of ledger) {
  if (!films.has(r.id)) films.set(r.id, []);
  films.get(r.id).push(r);
}
const plans = [];
for (const [id, lines] of films) {
  const film = index.films[String(id)];
  const rowOf = new Map(film.frames.map((f) => [f[0], f]));
  const sources = lines
    .sort((a, b) => a.frame - b.frame)
    .map((r) => ({
      file: `${id}/${r.frame}`,
      srcSha1: r.srcSha1,
      slot: rowOf.get(r.frame)?.[4] ?? -1,
      title: rowOf.get(r.frame)?.[5] >= 0 ? film.scenes[rowOf.get(r.frame)[5]] : null,
    }));
  plans.push({ id, sources });
}
const dry = await publishFrames({ mediaDir: media, encodedDir: encoded, films: plans, dry: true });
const states = dry.films.flatMap((f) => f.frames.map((x) => x.state));
check(
  states.length === ledger.length && states.every((s) => s === 'published'),
  `all ${ledger.length} ledger frames plan as already published`,
);
const numbersKept = dry.films.every((f) => {
  const byFile = new Map(f.frames.map((x) => [x.file, x.frame]));
  return films.get(f.id).every((r) => byFile.get(`${f.id}/${r.frame}`) === r.frame);
});
check(numbersKept, 'every frame keeps its number');
check(dry.copies.length === 0, `nothing to copy (${dry.copies.length})`);
check(dry.ledgerAdded === 0, `nothing to append to the ledger (${dry.ledgerAdded})`);
check(dry.changed === false && dry.indexText === text, 'stills.json identical');
check(dry.problems.length === 0, `no problems (${dry.problems.length})`);
const empty = await publishFrames({ mediaDir: media, encodedDir: encoded, films: [], dry: true });
check(empty.indexText === text && !empty.changed, 'an empty publish is a no-op');

// A planned frame for an existing film continues after its last number.
const someId = plans[0].id;
const extra = planFilm({
  id: someId,
  sources: [{ file: 'new', srcSha1: 'f'.repeat(40), slot: 0, title: null }],
  ledger,
  index,
});
const lastFrame = Math.max(...films.get(someId).map((r) => r.frame));
check(
  extra.frames[0].frame === lastFrame + 1 && extra.frames[0].state === 'new',
  `a new source for ${someId} gets frame ${lastFrame + 1}`,
);

// Rows derive from the manifest and the colours as the publisher derives them.
let rowBad = 0;
let fileBad = 0;
let checkedFiles = 0;
const t0 = Date.now();
for (const r of ledger) {
  const row = index.films[String(r.id)].frames.find((f) => f[0] === r.frame);
  const fr = fullBySrc.get(r.srcSha1);
  const tr = thumbBySrc.get(r.srcSha1);
  if (!row || !fr || !tr || row[1] !== fr.w || row[2] !== fr.h || row[3] !== colours[tr.sha1]) {
    if (rowBad++ < 5)
      console.log(`    row ${r.id}/${r.frame}: ${JSON.stringify(row)} vs ${fr?.w}x${fr?.h}`);
    continue;
  }
  for (const [rec, name] of [
    [fr, fullName(r.frame)],
    [tr, thumbName(r.frame)],
  ]) {
    const p = path.join(media, 'stills', String(r.id), name);
    checkedFiles++;
    if (!existsSync(p) || sha1(await fsp.readFile(p)) !== rec.sha1) {
      if (fileBad++ < 5) console.log(`    file ${p} differs from the manifest`);
    }
  }
}
check(rowBad === 0, `every row's width, height and colour match the manifest (${rowBad} differ)`);
check(
  fileBad === 0,
  `${checkedFiles} published files have the recorded bytes (${fileBad} differ, ${((Date.now() - t0) / 1000).toFixed(0)}s)`,
);

// Films whose sources were all dropped files (not posts) use the default grouping:
// fours in frame order.
const manifestSrc = new Map([...full.values()].map((r) => [r.srcSha1, r.src]));
let dropFilms = 0;
let groupBad = 0;
for (const [id, lines] of films) {
  if (!lines.every((r) => manifestSrc.get(r.srcSha1)?.startsWith('incoming/'))) continue;
  dropFilms++;
  const rows = index.films[String(id)].frames;
  if (!rows.every((f, i) => f[4] === Math.floor(i / 4) && f[5] === -1)) groupBad++;
}
check(
  groupBad === 0,
  `${dropFilms} films of dropped files are grouped in fours (${groupBad} differ)`,
);

// ---------------------------------------------------------------- (b)
console.log(`\n(b) re-encode ${SAMPLE} existing sources`);
const candidates = [...full.values()].filter((r) => existsSync(path.join(media, r.src)));
const step = Math.max(1, Math.floor(candidates.length / SAMPLE));
const picks = candidates.filter((_, i) => i % step === 0).slice(0, SAMPLE);
let same = 0;
let ssimOk = 0;
for (const r of picks) {
  const input = await fsp.readFile(path.join(media, r.src));
  for (const kind of ['full', 'thumb']) {
    const rec = kind === 'full' ? r : thumb.get(r.key);
    if (!rec) continue;
    const out = await encodeBuffer(input, kind);
    if (sha1(out.data) === rec.sha1) {
      same++;
      continue;
    }
    const stored = await fsp.readFile(path.join(encoded, kind, `${rec.key}.avif`));
    const s = await ssimY(out.data, stored);
    if (s >= 0.99) ssimOk++;
    console.log(`    ${kind} ${rec.key}: hash differs (${rec.enc}); SSIM-Y ${s.toFixed(4)}`);
  }
}
const total = picks.length * 2;
check(same + ssimOk === total, `${same}/${total} identical SHA-1, ${ssimOk} by SSIM-Y >= 0.99`);

// ---------------------------------------------------------------- (c)
console.log('\n(c) three-file sample film into a copy of the index');
const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'drxdesk-parity-'));
try {
  const fx = path.join(tmp, 'media');
  const fxEnc = path.join(fx, 'encoded');
  await fsp.mkdir(fx, { recursive: true });
  for (const f of ['stills.json', 'stills-ledger.jsonl']) {
    await fsp.copyFile(path.join(media, f), path.join(fx, f));
  }
  const id = 2_000_000_001; // not a film the index has
  const files = [];
  for (let i = 0; i < 3; i++) {
    const p = path.join(tmp, `sample-${i}.png`);
    await sharp({
      create: {
        width: 1280,
        height: 536,
        channels: 3,
        background: { r: 40 * i, g: 90, b: 160 - 30 * i },
      },
    })
      .composite([
        {
          input: Buffer.from(
            `<svg width="1280" height="536"><circle cx="${300 + 300 * i}" cy="268" r="120" fill="#fff"/></svg>`,
          ),
        },
      ])
      .png()
      .toFile(p);
    const s = sha1(await fsp.readFile(p));
    files.push({ file: p, key: sourceKey(s), src: `sample/${i}`, srcSha1: s });
  }
  await encodeSources({ encodedDir: fxEnc, sources: files });
  const sources = files.map((f, i) => ({
    file: path.basename(f.file),
    srcSha1: f.srcSha1,
    slot: i === 0 ? 0 : 1,
    title: i === 0 ? null : 'A sample scene',
  }));
  const res = await publishFrames({ mediaDir: fx, encodedDir: fxEnc, films: [{ id, sources }] });
  const after = JSON.parse(await fsp.readFile(path.join(fx, 'stills.json'), 'utf8'));
  const entry = after.films[String(id)];
  const shapeOf = (film) => ({
    keys: Object.keys(film).join(','),
    scenes: film.scenes.every((s) => typeof s === 'string'),
    rows: film.frames.every(
      (f) =>
        f.length === 6 &&
        Number.isInteger(f[0]) &&
        Number.isInteger(f[1]) &&
        Number.isInteger(f[2]) &&
        /^[0-9a-f]{6}$/.test(f[3]) &&
        Number.isInteger(f[4]) &&
        Number.isInteger(f[5]) &&
        f[5] < film.scenes.length,
    ),
  });
  const ref = index.films['603'] ?? Object.values(index.films)[0];
  check(
    JSON.stringify(shapeOf(entry)) === JSON.stringify(shapeOf(ref)),
    'same entry shape as an existing film',
  );
  check(
    JSON.stringify(entry.frames.map((f) => [f[0], f[4], f[5]])) === '[[1,0,-1],[2,1,0],[3,1,0]]',
    'frames 1 to 3, lead alone, one titled group',
  );
  const before = JSON.parse(text);
  delete after.films[String(id)];
  check(
    JSON.stringify({ ...after, updated: before.updated }) === text,
    'nothing else in the index changed (apart from the date)',
  );
  const ledgerAfter = parseJsonl(await fsp.readFile(path.join(fx, 'stills-ledger.jsonl'), 'utf8'));
  check(ledgerAfter.length === ledger.length + 3, 'three ledger lines appended');
  check(res.copied === 6, 'six files copied (full and tile per frame)');
  const again = await publishFrames({ mediaDir: fx, encodedDir: fxEnc, films: [{ id, sources }] });
  check(
    again.copied === 0 && again.ledgerAdded === 0 && !again.changed,
    'a second publish is a no-op',
  );
} finally {
  await fsp.rm(tmp, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall parity checks passed');
process.exit(failures ? 1 : 0);

/** Mean SSIM of the luma channels (8x8 windows) of two images of the same size. */
async function ssimY(a, b) {
  const grey = (buf) => sharp(buf).greyscale().raw().toBuffer({ resolveWithObject: true });
  const [x, y] = await Promise.all([grey(a), grey(b)]);
  if (x.info.width !== y.info.width || x.info.height !== y.info.height) return 0;
  const w = x.info.width;
  const h = x.info.height;
  const C1 = (0.01 * 255) ** 2;
  const C2 = (0.03 * 255) ** 2;
  let sum = 0;
  let n = 0;
  for (let by = 0; by + 8 <= h; by += 8) {
    for (let bx = 0; bx + 8 <= w; bx += 8) {
      let mx = 0;
      let my = 0;
      for (let j = 0; j < 8; j++)
        for (let i = 0; i < 8; i++) {
          const k = (by + j) * w + bx + i;
          mx += x.data[k];
          my += y.data[k];
        }
      mx /= 64;
      my /= 64;
      let vx = 0;
      let vy = 0;
      let cxy = 0;
      for (let j = 0; j < 8; j++)
        for (let i = 0; i < 8; i++) {
          const k = (by + j) * w + bx + i;
          const dx = x.data[k] - mx;
          const dy = y.data[k] - my;
          vx += dx * dx;
          vy += dy * dy;
          cxy += dx * dy;
        }
      vx /= 63;
      vy /= 63;
      cxy /= 63;
      sum += ((2 * mx * my + C1) * (2 * cxy + C2)) / ((mx * mx + my * my + C1) * (vx + vy + C2));
      n++;
    }
  }
  return n ? sum / n : 0;
}
