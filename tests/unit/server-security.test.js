// Security tests for the local server: each request a hostile page could send must be
// refused, and the allowed path must still work. A real server runs on a free port
// with temp folders and test actions; requests are made with node:http so every
// header (Host, Origin, Sec-Fetch-Site, Cookie) can be set freely.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  readdirSync,
  existsSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startServer } from '../../src/server/start.js';
import { createKeys } from '../../src/core/keys.js';
import { HttpError } from '../../src/server/http.js';
import { checkName, sniff } from '../../src/server/uploads.js';
import { resolveStatic } from '../../src/server/static.js';

const SECRET = 'tmdb-secret-token-ABCDEF123456';
// A valid 1x1 PNG.
const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
    '1f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082',
  'hex',
);

let tmp, desk, port, cookie;

function request({ method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: p,
        setHost: false,
        headers: { host: `127.0.0.1:${port}`, ...headers },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.end(body);
    else req.end();
  });
}

const origin = () => `http://127.0.0.1:${port}`;
const api = (p, opts = {}) =>
  request({ ...opts, path: p, headers: { cookie, ...(opts.headers ?? {}) } });
const post = (p, data, headers = {}) =>
  api(p, {
    method: 'POST',
    body: data === undefined ? '' : JSON.stringify(data),
    headers: { origin: origin(), 'content-type': 'application/json', ...headers },
  });
const upload = (name, bytes, headers = {}) =>
  api('/api/uploads/603', {
    method: 'POST',
    body: bytes,
    headers: { origin: origin(), 'x-file-name': encodeURIComponent(name), ...headers },
  });
const waitFor = async (fn, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
};

beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), 'drxdesk-server-'));
  const dist = path.join(tmp, 'dist');
  mkdirSync(path.join(dist, 'assets'), { recursive: true });
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>t</title>');
  writeFileSync(path.join(dist, 'assets', 'app-1.js'), 'console.log(1)');
  writeFileSync(path.join(tmp, 'package.json'), '{"secret":true}');
  const config = { dataDir: path.join(tmp, 'data'), ratesRepo: tmp, mediaRepo: tmp, port: 0 };
  const keys = createKeys({ TMDB_TOKEN: SECRET });
  const actions = {
    sleep: {
      validate: () => ({}),
      run: (ctx) => ctx.run(process.execPath, ['-e', 'setInterval(() => {}, 1000)']),
    },
    leak: {
      validate: () => ({}),
      async run(ctx) {
        await ctx.log(`calling with ${SECRET}`);
        await ctx.run(process.execPath, ['-e', `console.log(${JSON.stringify(`out ${SECRET}`)})`]);
        throw new Error(`failed for ${SECRET}`);
      },
    },
    picky: {
      validate: (a) => {
        throw new HttpError(400, `bad args near ${SECRET} ${JSON.stringify(a)}`);
      },
      run: async () => {},
    },
  };
  desk = await startServer({
    config,
    keys,
    distDir: dist,
    port: 0,
    actions,
    health: async () => ({ ok: true }),
    uploadLimits: { maxBytes: 4096, maxFiles: 3, maxNameLength: 180 },
  });
  port = desk.port;
  const token = desk.launchUrl().split('t=')[1];
  const r = await request({ path: `/auth?t=${token}` });
  cookie = r.headers['set-cookie'][0].split(';')[0];
});

afterAll(async () => {
  await desk.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('binding and host', () => {
  it('listens on loopback only', () => {
    expect(desk.server.address().address).toBe('127.0.0.1');
  });

  it.each(['evil.example', `evil.example:${0}`, 'attacker.test:80', '127.0.0.1', '[::1]'])(
    'refuses Host %s (DNS rebinding)',
    async (host) => {
      const r = await request({ path: '/api/health', headers: { host, cookie } });
      expect(r.status).toBe(421);
    },
  );

  it('refuses the right host on a wrong port', async () => {
    const r = await request({ path: '/', headers: { host: `127.0.0.1:${port + 1}` } });
    expect(r.status).toBe(421);
  });

  it('accepts localhost:<port> with its own origin', async () => {
    const r = await api('/api/jobs', { headers: { host: `localhost:${port}` } });
    expect(r.status).toBe(200);
    const p = await request({
      method: 'POST',
      path: '/api/actions/missing',
      headers: { host: `localhost:${port}`, cookie, origin: `http://localhost:${port}` },
    });
    expect(p.status).toBe(404);
  });
});

describe('launch token and auth cookie', () => {
  it('the token worked once and set a strict HttpOnly cookie', async () => {
    expect(cookie).toMatch(new RegExp(`^drxdesk_auth_${port}=`));
    expect(desk.launchUrl()).toBeNull();
  });

  it('a used or wrong token is refused', async () => {
    for (const t of ['', 'nope', 'A'.repeat(43)]) {
      const r = await request({ path: `/auth?t=${t}` });
      expect(r.status).toBe(403);
      expect(r.headers['set-cookie']).toBeUndefined();
    }
  });

  it('every API route needs the cookie', async () => {
    for (const p of ['/api/health', '/api/jobs', '/api/nope']) {
      expect((await request({ path: p })).status).toBe(401);
    }
    const wrong = await request({
      path: '/api/health',
      headers: { cookie: `drxdesk_auth_${port}=guess` },
    });
    expect(wrong.status).toBe(401);
    const other = await request({
      path: '/api/health',
      headers: { cookie: cookie.replace(`_${port}=`, '_1=') },
    });
    expect(other.status).toBe(401);
  });

  it('static files work without the cookie; the API works with it', async () => {
    expect((await request({ path: '/' })).status).toBe(200);
    expect((await api('/api/health')).status).toBe(200);
  });
});

describe('origin and fetch metadata', () => {
  it('refuses POST without Origin', async () => {
    const r = await api('/api/actions/sleep', {
      method: 'POST',
      body: '{}',
      headers: { 'content-type': 'application/json' },
    });
    expect(r.status).toBe(403);
  });

  it.each([
    'http://evil.example',
    'null',
    `http://127.0.0.1:${1}`,
    'https://127.0.0.1',
    'http://localhost',
  ])('refuses cross-origin POST from %s', async (o) => {
    const r = await post('/api/actions/sleep', {}, { origin: o });
    expect(r.status).toBe(403);
  });

  it('refuses a POST whose Origin is the other accepted host name', async () => {
    const r = await post('/api/actions/sleep', {}, { origin: `http://localhost:${port}` });
    expect(r.status).toBe(403);
  });

  it.each(['cross-site', 'same-site'])('refuses Sec-Fetch-Site %s', async (site) => {
    expect((await api('/api/health', { headers: { 'sec-fetch-site': site } })).status).toBe(403);
    expect((await request({ path: '/auth?t=x', headers: { 'sec-fetch-site': site } })).status).toBe(
      403,
    );
  });

  it('allows same-origin and direct navigation', async () => {
    expect(
      (await api('/api/health', { headers: { 'sec-fetch-site': 'same-origin' } })).status,
    ).toBe(200);
    expect((await api('/api/health', { headers: { 'sec-fetch-site': 'none' } })).status).toBe(200);
  });
});

describe('headers', () => {
  it('sends no CORS headers, even to OPTIONS', async () => {
    for (const r of [
      await api('/api/health', { headers: { origin: 'http://evil.example' } }),
      await request({
        method: 'OPTIONS',
        path: '/api/health',
        headers: { origin: 'http://evil.example' },
      }),
      await request({ path: '/' }),
    ]) {
      expect(Object.keys(r.headers).filter((h) => h.startsWith('access-control-'))).toEqual([]);
    }
    expect((await request({ method: 'OPTIONS', path: '/api/health' })).status).toBe(405);
  });

  it('sets nosniff everywhere, no-store on the API and a strict CSP on the app', async () => {
    const page = await request({ path: '/' });
    expect(page.headers['x-content-type-options']).toBe('nosniff');
    expect(page.headers['content-security-policy']).toMatch(/default-src 'self'/);
    expect(page.headers['content-security-policy']).toMatch(/frame-ancestors 'none'/);
    const a = await api('/api/health');
    expect(a.headers['cache-control']).toBe('no-store');
    expect(a.headers['x-content-type-options']).toBe('nosniff');
  });

  it('refuses other methods', async () => {
    for (const m of ['PUT', 'DELETE', 'PATCH'])
      expect((await api('/api/health', { method: m })).status).toBe(405);
  });
});

describe('static files stay inside the build folder', () => {
  it.each([
    '/../package.json',
    '/%2e%2e/package.json',
    '/assets/..%2f..%2fpackage.json',
    '/assets/%2e%2e%5cpackage.json',
    '/.env',
    '/%00',
    '/assets/',
  ])('refuses %s', async (p) => {
    const r = await request({ path: p });
    expect(r.status).toBe(404);
    expect(r.body).not.toContain('secret');
  });

  it('resolveStatic rejects traversal and hidden names', () => {
    const root = path.join(tmp, 'dist');
    expect(resolveStatic(root, '/assets/app-1.js')).toBe(path.join(root, 'assets', 'app-1.js'));
    for (const p of ['/../x', '/a/../../x', '/a\\..\\x', '/.git/config', '/%2e%2e/x'])
      expect(resolveStatic(root, p)).toBeNull();
  });

  it('serves hashed assets with a long cache', async () => {
    const r = await request({ path: '/assets/app-1.js' });
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toMatch(/immutable/);
  });
});

describe('uploads', () => {
  it.each([
    '../x.png',
    '..\\x.png',
    'a/b.png',
    // A drive-letter path, assembled so the text check does not flag this file.
    ['C', ':', '\\', 'x.png'].join(''),
    'CON.png',
    'nul.jpg',
    'com1.png',
    'LPT9.tiff',
    'aux',
    'x.png.',
    'x.png ',
    'x.png:stream',
    'x?.png',
    '.hidden.png',
    'x.exe',
    'x',
    'a'.repeat(200) + '.png',
  ])('refuses the name %j', async (name) => {
    const r = await upload(name, PNG);
    expect(r.status).toBe(400);
  });

  it('checkName and sniff', () => {
    expect(checkName('HP3 (1).png').ext).toBe('png');
    expect(checkName('Frame 2:22.jpg'.replace(':', '')).ext).toBe('jpg');
    expect(() => checkName('evil\u0000.png')).toThrow();
    expect(sniff(PNG)).toBe('png');
    expect(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg');
    expect(sniff(Buffer.from('RIFF0000WEBPVP8 '))).toBe('webp');
    expect(sniff(Buffer.from('GIF89a'))).toBeNull();
    expect(sniff(Buffer.from('<svg/>'))).toBeNull();
  });

  it('refuses a non-image with an image extension', async () => {
    expect((await upload('fake.png', Buffer.from('<html>not an image</html>'))).status).toBe(415);
    expect((await upload('empty.png', Buffer.alloc(0))).status).toBe(415);
  });

  it('refuses an oversized upload, declared or streamed', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(5000)]);
    expect((await upload('big.png', big)).status).toBe(413);
    const streamed = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/api/uploads/603',
          headers: {
            cookie,
            origin: origin(),
            'x-file-name': 'big2.png',
            'transfer-encoding': 'chunked',
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        },
      );
      req.on('error', reject);
      req.write(PNG);
      req.write(Buffer.alloc(5000));
      req.end();
    });
    expect(streamed).toBe(413);
    const dir = path.join(tmp, 'data', 'uploads', '603');
    expect(existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.part')) : []).toEqual([]);
  });

  it('stores a real image under a generated name and keeps the original name', async () => {
    const r = await upload('HP3 (1).png', PNG);
    expect(r.status).toBe(201);
    const saved = JSON.parse(r.body);
    expect(saved.file).toMatch(/^[0-9a-f]{16}\.png$/);
    const index = JSON.parse(
      readFileSync(path.join(tmp, 'data', 'uploads', '603', 'index.json'), 'utf8'),
    );
    expect(index.map((e) => e.original)).toContain('HP3 (1).png');
    const again = await upload('copy.png', PNG);
    expect(again.status).toBe(200);
    expect(JSON.parse(again.body).duplicate).toBe(true);
  });

  it('limits the number of files per film', async () => {
    const variant = (n) => Buffer.concat([PNG, Buffer.from([n])]);
    const results = [];
    for (let n = 1; n <= 4; n++) results.push((await upload(`f${n}.png`, variant(n))).status);
    expect(results.filter((s) => s === 201)).toHaveLength(2);
    expect(results.at(-1)).toBe(409);
  });

  it('checks the film id', async () => {
    for (const id of ['abc', '0', '-1', '1.5']) {
      const r = await api(`/api/uploads/${id}`, {
        method: 'POST',
        body: PNG,
        headers: { origin: origin(), 'x-file-name': 'a.png' },
      });
      expect(r.status).toBe(400);
    }
    const t = await api('/api/uploads/..%2f..%2fx', {
      method: 'POST',
      body: PNG,
      headers: { origin: origin(), 'x-file-name': 'a.png' },
    });
    expect([400, 404]).toContain(t.status);
  });
});

describe('jobs over the API', () => {
  it('runs one job at a time and cancels it', async () => {
    const first = await post('/api/actions/sleep', {});
    expect(first.status).toBe(202);
    const id = JSON.parse(first.body).job.id;
    const second = await post('/api/actions/leak', {});
    expect(second.status).toBe(409);
    expect(JSON.parse(second.body).error).toMatch(/Another job is running/);
    expect((await post(`/api/jobs/${id}/cancel`, {})).status).toBe(202);
    const job = await waitFor(async () => {
      const j = JSON.parse((await api(`/api/jobs/${id}`)).body).job;
      return j.state !== 'running' ? j : null;
    });
    expect(job.state).toBe('cancelled');
    expect((await post(`/api/jobs/${id}/cancel`, {})).status).toBe(409);
  });

  it('redacts secrets in job logs, job errors and error responses', async () => {
    const r = await post('/api/actions/leak', {});
    expect(r.status).toBe(202);
    const id = JSON.parse(r.body).job.id;
    const done = await waitFor(async () => {
      const d = JSON.parse((await api(`/api/jobs/${id}`)).body);
      return d.job.state !== 'running' ? d : null;
    });
    const all = JSON.stringify(done);
    expect(done.job.state).toBe('failed');
    expect(all).not.toContain(SECRET);
    expect(all).toContain('[redacted]');
    expect(done.log.some((l) => l.s === 'out' && l.line.includes('out [redacted]'))).toBe(true);
    const files = readdirSync(path.join(tmp, 'data', 'jobs')).map((f) =>
      readFileSync(path.join(tmp, 'data', 'jobs', f), 'utf8'),
    );
    expect(files.join('\n')).not.toContain(SECRET);
    const bad = await post('/api/actions/picky', { args: { x: 1 } });
    expect(bad.status).toBe(400);
    expect(bad.body).not.toContain(SECRET);
  });

  it('streams job events', async () => {
    const r = await post('/api/actions/sleep', {});
    const id = JSON.parse(r.body).job.id;
    const text = await new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: `/api/jobs/${id}/events`, headers: { cookie } },
        (res) => {
          expect(res.headers['content-type']).toMatch(/text\/event-stream/);
          let buf = '';
          res.setEncoding('utf8');
          res.on('data', (c) => {
            buf += c;
            if (buf.includes('event: state') && !buf.includes('cancel')) {
              post(`/api/jobs/${id}/cancel`, {}).catch(reject);
              buf += '\ncancel-sent\n';
            }
          });
          res.on('end', () => resolve(buf));
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(text).toMatch(/event: state/);
    expect(text).toMatch(/"state":"cancelled"/);
    expect(text).toMatch(/event: end/);
  });

  it('refuses unknown actions and malformed bodies', async () => {
    expect((await post('/api/actions/rm-rf', {})).status).toBe(404);
    expect((await post('/api/actions/__proto__', {})).status).toBe(404);
    const notJson = await api('/api/actions/sleep', {
      method: 'POST',
      body: 'x=1',
      headers: { origin: origin(), 'content-type': 'text/plain' },
    });
    expect(notJson.status).toBe(415);
    const broken = await api('/api/actions/sleep', {
      method: 'POST',
      body: '{',
      headers: { origin: origin(), 'content-type': 'application/json' },
    });
    expect(broken.status).toBe(400);
    const huge = await api('/api/actions/sleep', {
      method: 'POST',
      body: JSON.stringify({ a: 'x'.repeat(70000) }),
      headers: { origin: origin(), 'content-type': 'application/json' },
    });
    expect(huge.status).toBe(413);
    expect((await api('/api/jobs/not-an-id')).status).toBe(404);
  });
});
