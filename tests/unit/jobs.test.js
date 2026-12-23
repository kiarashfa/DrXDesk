import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createJobRunner, BusyError, pidAlive } from '../../src/core/jobs.js';
import { listenFrom } from '../../src/server/start.js';

let dir;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'drxdesk-jobs-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const forever = ['-e', 'setInterval(() => {}, 1000)'];

async function waitGone(pid, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!pidAlive(pid)) return true;
    await sleep(100);
  }
  return false;
}

describe('job runner', () => {
  it('runs one job at a time (in-process and lock file)', async () => {
    const runner = await createJobRunner({ dir });
    const { job, done } = await runner.start('long', {}, (ctx) =>
      ctx.run(process.execPath, forever),
    );
    expect(existsSync(path.join(dir, 'lock'))).toBe(true);
    await expect(runner.start('other', {}, async () => {})).rejects.toBeInstanceOf(BusyError);
    runner.cancel(job.id);
    await done;
    expect(runner.get(job.id).state).toBe('cancelled');
    expect(existsSync(path.join(dir, 'lock'))).toBe(false);
    const next = await runner.start('quick', {}, async () => 42);
    await next.done;
    expect(runner.get(next.job.id)).toMatchObject({ state: 'done', result: 42 });
  });

  it('refuses to start while another live process holds the lock', async () => {
    const other = spawn(process.execPath, forever, { stdio: 'ignore' });
    try {
      writeFileSync(path.join(dir, 'lock'), JSON.stringify({ pid: other.pid, jobId: 'x', at: 1 }));
      const runner = await createJobRunner({ dir });
      await expect(runner.start('a', {}, async () => {})).rejects.toBeInstanceOf(BusyError);
    } finally {
      other.kill();
    }
  });

  it('clears a stale lock left by a process that is gone', async () => {
    const gone = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });
    await new Promise((r) => gone.on('exit', r));
    writeFileSync(path.join(dir, 'lock'), JSON.stringify({ pid: gone.pid, jobId: 'x', at: 1 }));
    const runner = await createJobRunner({ dir });
    expect(existsSync(path.join(dir, 'lock'))).toBe(false);
    const { done, job } = await runner.start('a', {}, async () => 'ok');
    await done;
    expect(runner.get(job.id).state).toBe('done');
  });

  it('cancel ends the whole process tree', async () => {
    const pidFile = path.join(dir, 'grandchild.pid');
    const script = `
      const { spawn } = require('node:child_process');
      const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
      setInterval(() => {}, 1000);
    `;
    const runner = await createJobRunner({ dir });
    const { job, done } = await runner.start('tree', {}, (ctx) =>
      ctx.run(process.execPath, ['-e', script]),
    );
    const end = Date.now() + 5000;
    while (!existsSync(pidFile) && Date.now() < end) await sleep(50);
    const gpid = Number(readFileSync(pidFile, 'utf8'));
    expect(pidAlive(gpid)).toBe(true);
    expect(runner.cancel(job.id)).toBe(true);
    await done;
    expect(runner.get(job.id).state).toBe('cancelled');
    expect(await waitGone(gpid)).toBe(true);
  });

  it('marks a job cut off by a restart as interrupted', async () => {
    const id = '20261201-120000-abcdef';
    writeFileSync(
      path.join(dir, `${id}.json`),
      JSON.stringify({ id, action: 'release', args: {}, state: 'running', startedAt: 1 }),
    );
    const runner = await createJobRunner({ dir });
    expect(runner.get(id)).toMatchObject({ state: 'interrupted' });
    expect(JSON.parse(readFileSync(path.join(dir, `${id}.json`), 'utf8')).state).toBe(
      'interrupted',
    );
    expect(runner.current()).toBeNull();
  });

  it('keeps a running job of another live DrXDesk process as running', async () => {
    const other = spawn(process.execPath, forever, { stdio: 'ignore' });
    try {
      const id = '20261201-120000-aaaaaa';
      writeFileSync(
        path.join(dir, `${id}.json`),
        JSON.stringify({ id, action: 'x', args: {}, state: 'running', startedAt: 1 }),
      );
      writeFileSync(path.join(dir, 'lock'), JSON.stringify({ pid: other.pid, jobId: id, at: 1 }));
      const runner = await createJobRunner({ dir });
      expect(runner.get(id).state).toBe('running');
    } finally {
      other.kill();
    }
  });

  it('logs every line, redacted, in order, and tells listeners', async () => {
    const runner = await createJobRunner({
      dir,
      redact: (s) => s.split('s3cret').join('[redacted]'),
    });
    const events = [];
    const { job, done } = await runner.start('talk', {}, async (ctx) => {
      await ctx.log('start s3cret');
      const r = await ctx.run(process.execPath, [
        '-e',
        'console.log("a s3cret"); console.error("b"); console.log("c")',
      ]);
      return { code: r.code };
    });
    runner.subscribe(job.id, (e) => events.push(e));
    await done;
    const lines = (await runner.logOf(job.id)).map((e) => `${e.s}:${e.line}`);
    expect(lines[0]).toBe('info:start [redacted]');
    expect(lines).toContain('out:a [redacted]');
    expect(lines).toContain('err:b');
    expect(lines.indexOf('out:a [redacted]')).toBeLessThan(lines.indexOf('out:c'));
    expect(readFileSync(path.join(dir, `${job.id}.log`), 'utf8')).not.toContain('s3cret');
    expect(events.at(-1)).toEqual({ type: 'end' });
    expect(runner.get(job.id)).toMatchObject({ state: 'done', result: { code: 0 } });
  });

  it('records a failure with its message', async () => {
    const runner = await createJobRunner({ dir });
    const { job, done } = await runner.start('boom', {}, async () => {
      throw new Error('it broke');
    });
    await done;
    expect(runner.get(job.id)).toMatchObject({ state: 'failed', error: 'it broke' });
    expect(runner.list()[0].id).toBe(job.id);
  });

  it('ignores ids that are not job ids', async () => {
    const runner = await createJobRunner({ dir });
    expect(runner.isValidId('../../etc/passwd')).toBe(false);
    expect(await runner.logOf('../x')).toEqual([]);
  });
});

describe('port selection', () => {
  it('moves to the next port when the first is busy', async () => {
    const a = http.createServer();
    const first = await listenFrom(a, 0);
    const b = http.createServer();
    try {
      const got = await listenFrom(b, first);
      expect(got).toBe(first + 1);
      expect(b.address().address).toBe('127.0.0.1');
    } finally {
      await new Promise((r) => b.close(r));
      await new Promise((r) => a.close(r));
    }
  });
});
