// Job runner: one job at a time, persisted state, streamed and redacted logs, cancel.
//
// A job is a named action run as an async function. It spawns processes only through
// ctx.run (argument arrays, no shell), so cancelling can end the whole process tree.
// Two guards keep jobs exclusive: an in-process flag and a lock file holding the owner's
// PID, created atomically, so a second DrXDesk process cannot start a job either. A lock
// left by a process that no longer exists is removed on start.
//
// State lives in <dir>/<id>.json and the log in <dir>/<id>.log (one JSON line per
// entry), so a closed browser or a restart can show what happened. A job still marked
// "running" when the runner starts was cut off and becomes "interrupted".

import { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { run } from './proc.js';
import { writeFileAtomic } from './fsx.js';

export class BusyError extends Error {
  constructor(message = 'Another job is running. Wait for it to finish or cancel it.') {
    super(message);
    this.name = 'BusyError';
  }
}

const STATES = new Set(['running', 'done', 'failed', 'cancelled', 'interrupted']);
const MAX_LINE = 4000;

/** True when a process with this PID exists. */
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function newId(now) {
  const d = new Date(now);
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `${stamp}-${randomBytes(3).toString('hex')}`;
}

const ID_RE = /^\d{8}-\d{6}-[0-9a-f]{6}$/;

/**
 * @param {object} opts
 * @param {string} opts.dir folder for job state, logs and the lock file
 * @param {(s: string) => string} [opts.redact] scrubs secrets from every log line and error
 * @param {() => number} [opts.now]
 * @param {number} [opts.pid] this process's PID (tests use another value)
 */
export async function createJobRunner({
  dir,
  redact = (s) => s,
  now = Date.now,
  pid = process.pid,
}) {
  await fsp.mkdir(dir, { recursive: true });
  const lockFile = path.join(dir, 'lock');
  const jobs = new Map(); // id -> state
  const listeners = new Map(); // id -> Set(fn)
  let current = null; // { id, controller }

  const file = (id, ext) => path.join(dir, `${id}.${ext}`);
  const save = (job) => writeFileAtomic(file(job.id, 'json'), JSON.stringify(job, null, 2) + '\n');
  const emit = (id, event) => {
    for (const fn of listeners.get(id) ?? []) {
      try {
        fn(event);
      } catch {
        // a broken listener must not stop the job
      }
    }
  };

  async function readLock() {
    try {
      return JSON.parse(await fsp.readFile(lockFile, 'utf8'));
    } catch {
      return null;
    }
  }

  // Recover: drop a stale lock, mark cut-off jobs as interrupted.
  const lock = await readLock();
  if (lock && !pidAlive(lock.pid)) await fsp.rm(lockFile, { force: true });
  for (const name of await fsp.readdir(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const job = JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8'));
      if (!ID_RE.test(job.id) || !STATES.has(job.state)) continue;
      if (job.state === 'running') {
        const owner = lock && lock.jobId === job.id && pidAlive(lock.pid) && lock.pid !== pid;
        if (!owner) {
          job.state = 'interrupted';
          job.endedAt = job.endedAt ?? now();
          job.error = 'DrXDesk stopped while this job was running.';
          await save(job);
        }
      }
      jobs.set(job.id, job);
    } catch {
      // unreadable state files are skipped, never deleted
    }
  }

  async function takeLock(jobId) {
    const held = await readLock();
    if (held && pidAlive(held.pid)) throw new BusyError();
    if (held) await fsp.rm(lockFile, { force: true });
    try {
      const fh = await fsp.open(lockFile, 'wx');
      await fh.writeFile(JSON.stringify({ pid, jobId, at: now() }));
      await fh.close();
    } catch (e) {
      if (e.code === 'EEXIST') throw new BusyError();
      throw e;
    }
  }

  async function appendLog(job, stream, text, t) {
    const line = redact(String(text)).slice(0, MAX_LINE);
    const entry = { t, s: stream, line };
    await fsp.appendFile(file(job.id, 'log'), JSON.stringify(entry) + '\n');
    emit(job.id, { type: 'log', ...entry });
  }

  return {
    /** The running job's state, or null. */
    current: () => (current ? jobs.get(current.id) : null),

    get: (id) => jobs.get(id) ?? null,

    /** Most recent first. */
    list: (limit = 20) =>
      [...jobs.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, limit),

    /**
     * Start an action. Rejects with BusyError while another job runs.
     * @param {string} action name, recorded in the state
     * @param {object} args validated arguments, recorded in the state
     * @param {(ctx: object) => Promise<object|void>} fn the work
     */
    async start(action, args, fn) {
      if (current) throw new BusyError();
      const id = newId(now());
      current = { id, controller: new AbortController() };
      try {
        await takeLock(id);
      } catch (e) {
        current = null;
        throw e;
      }
      const job = { id, action, args, state: 'running', startedAt: now() };
      jobs.set(id, job);
      await save(job);
      emit(id, { type: 'state', job });
      const { signal } = current.controller;
      const queue = [];
      // One write at a time: appends that overlap can land in the wrong order.
      let last = Promise.resolve();
      const log = (stream, text) => {
        const t = now();
        const p = last.then(() => appendLog(job, stream, text, t));
        last = p.catch(() => {});
        queue.push(p);
        return p;
      };
      let lastSave = 0;
      const ctx = {
        signal,
        log: (text) => log('info', text),
        /** Run a process; its output lines go to the job log (and to opts.onLine). */
        run: (cmd, argv, opts = {}) =>
          run(cmd, argv, {
            timeoutMs: 10 * 60_000,
            ...opts,
            signal,
            onLine: (s, line) => {
              opts.onLine?.(s, line);
              return log(s, line);
            },
          }),
        /** Record progress ({ done, total, label }); listeners get a state event. */
        progress: (p) => {
          job.progress = { done: p.done, total: p.total, label: p.label ?? null };
          emit(id, { type: 'state', job });
          if (now() - lastSave > 1000) {
            lastSave = now();
            queue.push(save(job));
          }
        },
      };
      const done = (async () => {
        // The final state is published only after the runner is free again, so a caller
        // that sees "done" can start the next job at once.
        let state;
        let result;
        let error;
        try {
          result = await fn(ctx);
          state = signal.aborted ? 'cancelled' : 'done';
        } catch (e) {
          state = signal.aborted ? 'cancelled' : 'failed';
          error = redact(e?.message ?? String(e));
          await log('err', error);
        } finally {
          await Promise.allSettled(queue);
          await fsp.rm(lockFile, { force: true });
          current = null;
          job.state = state ?? 'failed';
          if (result !== undefined) job.result = result;
          if (error !== undefined) job.error = error;
          job.endedAt = now();
          await save(job);
          emit(id, { type: 'state', job });
          emit(id, { type: 'end' });
        }
      })();
      return { job, done };
    },

    /** Cancel the running job. Returns false when there is nothing to cancel. */
    cancel(id) {
      if (!current || current.id !== id) return false;
      current.controller.abort();
      return true;
    },

    /** Log entries written so far. */
    async logOf(id) {
      if (!ID_RE.test(id) || !existsSync(file(id, 'log'))) return [];
      const text = await fsp.readFile(file(id, 'log'), 'utf8');
      return text
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          try {
            return JSON.parse(l);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    },

    /** Listen to a job's events ({ type: 'log'|'state'|'end' }). Returns an unsubscribe. */
    subscribe(id, fn) {
      if (!listeners.has(id)) listeners.set(id, new Set());
      listeners.get(id).add(fn);
      return () => listeners.get(id)?.delete(fn);
    },

    isValidId: (id) => ID_RE.test(id),
  };
}
