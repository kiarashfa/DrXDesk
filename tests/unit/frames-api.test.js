// The frame sheet over HTTP on a fixture frame host (a film with two published frames):
// upload, checks (near duplicates, aspect), groups, previews, published frames, remove,
// the encode job with its progress, and the numbering a publish would give. Nothing is
// published here; the fixture's index and ledger must stay unchanged.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, promises as fsp, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createKeys } from '../../src/core/keys.js';
import { startServer } from '../../src/server/start.js';
import { encodeSources } from '../../src/pipeline/encode.js';
import { publishFrames } from '../../src/pipeline/publish.js';
import { sha1, sourceKey } from '../../src/pipeline/settings.js';

let tmp, media, desk, port, cookie;

function request(method, p, { body, headers = {}, raw } = {}) {
  return new Promise((resolve, reject) => {
    const data = raw ?? (body === undefined ? undefined : JSON.stringify(body));
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: p,
        headers: {
          cookie,
          ...(method === 'POST' ? { origin: `http://127.0.0.1:${port}` } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          let json = null;
          try {
            json = JSON.parse(buf.toString('utf8'));
          } catch {
            // binary
          }
          resolve({ status: res.statusCode, headers: res.headers, json, buf });
        });
      },
    );
    req.on('error', reject);
    req.end(data);
  });
}
const get = (p) => request('GET', p);
const post = (p, body = {}) => request('POST', p, { body });
const upload = (id, name, buf) =>
  request('POST', `/api/uploads/${id}`, {
    raw: buf,
    headers: {
      'x-file-name': encodeURIComponent(name),
      'content-type': 'application/octet-stream',
    },
  });

async function image(seed, { width = 640, height = 268 } = {}) {
  const svg = `<svg width="${width}" height="${height}"><rect width="100%" height="100%" fill="rgb(${(seed * 70) % 255},${(seed * 40 + 60) % 255},120)"/><circle cx="${60 + seed * 40}" cy="${height / 2}" r="${Math.round(height / 4)}" fill="#fff"/><rect x="${(seed * 37) % width}" y="5" width="40" height="${height - 10}" fill="#111"/></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function waitJob(id) {
  for (let i = 0; i < 600; i++) {
    const j = await get(`/api/jobs/${id}`);
    if (j.json.job.state !== 'running') return j.json;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('job did not finish');
}

let publishedA;
beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), 'drxdesk-frames-'));
  media = path.join(tmp, 'media');
  mkdirSync(media, { recursive: true });
  // Two published frames for film 77 (through the pipeline itself).
  const enc = path.join(media, 'encoded');
  const srcs = [];
  for (const seed of [1, 2]) {
    const buf = await image(seed);
    const file = path.join(tmp, `pub${seed}.png`);
    await fsp.writeFile(file, buf);
    srcs.push({ file, src: `p/${seed}`, key: sourceKey(sha1(buf)), srcSha1: sha1(buf) });
  }
  publishedA = await image(1);
  await encodeSources({ encodedDir: enc, sources: srcs });
  await publishFrames({
    mediaDir: media,
    encodedDir: enc,
    films: [
      {
        id: 77,
        sources: srcs.map((s, i) => ({ file: `p${i}`, srcSha1: s.srcSha1, slot: i, title: null })),
      },
    ],
  });
  desk = await startServer({
    config: { dataDir: path.join(tmp, 'desk'), ratesRepo: tmp, mediaRepo: media, port: 0 },
    keys: createKeys({}),
    port: 0,
    health: async () => ({ ok: true }),
  });
  port = desk.port;
  const auth = await new Promise((resolve) =>
    http.get(desk.launchUrl(), (res) => (res.resume(), resolve(res.headers['set-cookie'][0]))),
  );
  cookie = auth.split(';')[0];
}, 60_000);

afterAll(async () => {
  await desk?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('frame sheet', () => {
  const stored = [];
  let before;

  it('takes uploads and reports checks and the numbering a publish would give', async () => {
    before = {
      index: await fsp.readFile(path.join(media, 'stills.json'), 'utf8'),
      ledger: await fsp.readFile(path.join(media, 'stills-ledger.jsonl'), 'utf8'),
    };
    // A letterboxed JPEG copy of published frame 1, a new frame, a portrait one.
    const boxed = await sharp(publishedA)
      .extend({ top: 40, bottom: 40, background: '#000' })
      .jpeg({ quality: 80 })
      .toBuffer();
    for (const [name, buf] of [
      ['copy of one.jpg', boxed],
      ['new.png', await image(5)],
      ['tall.png', await image(6, { width: 268, height: 640 })],
    ]) {
      const r = await upload(77, name, buf);
      expect(r.status).toBe(201);
      stored.push(r.json.file);
    }
    const s = await get('/api/frames/77');
    expect(s.status).toBe(200);
    expect(s.json.uploads.map((u) => [u.original, u.w, u.h])).toEqual([
      ['copy of one.jpg', 640, 348],
      ['new.png', 640, 268],
      ['tall.png', 268, 640],
    ]);
    expect(s.json.published.frames.map((f) => f.frame)).toEqual([1, 2]);
    const near = s.json.warnings.near;
    expect(near.some((p) => p.a === stored[0] && p.b === '#1' && p.published)).toBe(true);
    expect(near.some((p) => p.a === stored[1] || p.b === stored[1])).toBe(false);
    expect(s.json.warnings.aspect.map((a) => a.file)).toContain(stored[2]);
    expect(s.json.warnings.small).toHaveLength(3);
    expect(s.json.groups).toMatchObject({ saved: false, lead: null });
    expect(s.json.encode).toEqual({ full: 0, thumb: 0, total: 3 });
    expect(s.json.plan.leadKept).toBe(true);
    expect(s.json.plan.problems[0]).toMatch(/not encoded/);
  });

  it('saves groups (1 to 4 frames) and refuses a five-frame group', async () => {
    const ok = await post('/api/frames/77/groups', {
      lead: null,
      groups: [{ title: 'Night #DrX', files: [stored[1], stored[0]] }, { files: [stored[2]] }],
    });
    expect(ok.status).toBe(200);
    expect(ok.json.groups[0].title).toBe('Night');
    const five = await post('/api/frames/77/groups', {
      groups: [{ files: [...stored, stored[0], stored[1]] }],
    });
    expect(five.status).toBe(400);
    const s = await get('/api/frames/77');
    expect(s.json.groups.saved).toBe(true);
    expect(s.json.groups.groups.map((g) => g.files)).toEqual([[stored[1], stored[0]], [stored[2]]]);
  });

  it('serves previews and published frames, refuses bad names', async () => {
    const p = await get(`/api/frames/77/preview/${stored[2]}`);
    expect(p.status).toBe(200);
    expect(p.headers['content-type']).toBe('image/webp');
    const m = await sharp(p.buf).metadata();
    expect(Math.max(m.width, m.height)).toBeLessThanOrEqual(480);
    const pub = await get('/api/frames/77/published/001-640.avif');
    expect(pub.status).toBe(200);
    expect(pub.headers['content-type']).toBe('image/avif');
    expect((await get('/api/frames/77/published/..%2fstills.json')).status).toBe(400);
    expect((await get('/api/frames/77/published/003.avif')).status).toBe(404);
    expect((await get('/api/frames/77/preview/..%2findex.json')).status).toBe(400);
    expect((await get('/api/frames/abc')).status).toBe(400);
    expect((await post('/api/frames/stop')).status).toBe(409);
  });

  it('encodes as a job with progress, then numbers the new frames after the old', async () => {
    const r = await post('/api/actions/encode-frames', { args: { ids: [77] } });
    expect(r.status).toBe(202);
    const done = await waitJob(r.json.job.id);
    expect(done.job.state).toBe('done');
    expect(done.job.result).toMatchObject({
      ok: true,
      stopped: false,
      verify: { ok: 6, pending: 0, damaged: 0 },
    });
    expect(done.job.progress).toMatchObject({ done: 6, total: 6 });
    const s = await get('/api/frames/77');
    expect(s.json.encode).toEqual({ full: 3, thumb: 3, total: 3 });
    expect(s.json.plan.problems).toEqual([]);
    expect(s.json.plan.frames.map((f) => [f.frame, f.group, f.title, f.state])).toEqual([
      [3, 2, 'Night', 'new'],
      [4, 2, 'Night', 'new'],
      [5, 3, null, 'new'],
    ]);
    const bad = await post('/api/actions/encode-frames', { args: { ids: [0] } });
    expect(bad.status).toBe(400);
  });

  it('removes a dropped file and lists films with dropped frames and the meter', async () => {
    const r = await post('/api/frames/77/remove', { file: stored[2] });
    expect(r.status).toBe(200);
    expect(existsSync(path.join(tmp, 'desk', 'uploads', '77', stored[2]))).toBe(false);
    const s = await get('/api/frames/77');
    expect(s.json.uploads).toHaveLength(2);
    expect(s.json.groups.groups.map((g) => g.files)).toEqual([[stored[1], stored[0]]]);
    expect((await post('/api/frames/77/remove', { file: stored[2] })).status).toBe(404);
    const list = await get('/api/frames');
    expect(list.json.pending).toMatchObject([{ id: 77, files: 2 }]);
    expect(list.json.meter).toMatchObject({ limit: 1024 ** 3, warn: false, estimated: false });
    expect(list.json.meter.stills).toBeGreaterThan(0);
    expect(list.json.meter.waiting).toBeGreaterThan(0);
  });

  it('left the frame host untouched', async () => {
    expect(await fsp.readFile(path.join(media, 'stills.json'), 'utf8')).toBe(before.index);
    expect(await fsp.readFile(path.join(media, 'stills-ledger.jsonl'), 'utf8')).toBe(before.ledger);
    expect(await fsp.readdir(path.join(media, 'stills', '77'))).toHaveLength(4);
  });
});
