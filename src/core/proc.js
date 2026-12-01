// Child process runner: argument arrays only (never a shell string), a hard timeout,
// and whole-tree termination so a stuck grandchild cannot outlive its job.

import { spawn } from 'node:child_process';

/**
 * Kill a process and all of its descendants. On Windows a plain kill only ends the
 * direct child, so taskkill /T walks the tree.
 * @param {import('node:child_process').ChildProcess} child
 */
export function killTree(child) {
  if (!child || child.exitCode !== null || child.pid === undefined) return Promise.resolve();
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      const k = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
      });
      k.on('error', () => {
        child.kill('SIGKILL');
        resolve();
      });
      k.on('exit', () => resolve());
    });
  }
  try {
    // Negative pid: the process group created by `detached` below.
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
  return Promise.resolve();
}

/**
 * Split a stream into lines and call `fn` for each complete line (CR LF or LF).
 * @param {import('node:stream').Readable} stream
 * @param {(line: string) => void} fn
 */
function eachLine(stream, fn) {
  let rest = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    const parts = (rest + chunk).split(/\r?\n/);
    rest = parts.pop();
    for (const p of parts) fn(p);
  });
  stream.on('end', () => {
    if (rest) fn(rest);
  });
}

/**
 * Run a command to completion.
 * @param {string} cmd executable (resolved through PATH, no shell)
 * @param {string[]} args
 * @param {object} [opts]
 * @param {string} [opts.cwd]
 * @param {NodeJS.ProcessEnv} [opts.env]
 * @param {number} [opts.timeoutMs] default 60 s
 * @param {string} [opts.input] written to stdin, which is then closed
 * @param {number} [opts.maxOutput] bytes kept per stream, default 16 MB
 * @param {AbortSignal} [opts.signal] aborting kills the whole process tree
 * @param {(stream: 'out'|'err', line: string) => void} [opts.onLine] called per output line
 * @returns {Promise<{ code: number|null, stdout: string, stderr: string, timedOut: boolean,
 *   cancelled: boolean }>}
 */
export function run(cmd, args, opts = {}) {
  const {
    cwd,
    env = process.env,
    timeoutMs = 60_000,
    input,
    maxOutput = 16 * 1024 * 1024,
    signal,
    onLine,
  } = opts;
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) {
    return Promise.reject(new TypeError('args must be an array of strings'));
  }
  if (signal?.aborted) {
    return Promise.resolve({
      code: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      cancelled: true,
    });
  }
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    let timedOut = false;
    let cancelled = false;
    const keep = (list, size) => (d) => {
      const b = Buffer.from(d);
      if (size.n < maxOutput) list.push(b);
      size.n += b.length;
    };
    const outSize = { n: 0 };
    const errSize = { n: 0 };
    if (onLine) {
      eachLine(child.stdout, (l) => {
        keep(out, outSize)(l + '\n');
        onLine('out', l);
      });
      eachLine(child.stderr, (l) => {
        keep(err, errSize)(l + '\n');
        onLine('err', l);
      });
    } else {
      child.stdout.on('data', keep(out, outSize));
      child.stderr.on('data', keep(err, errSize));
    }
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    const onAbort = () => {
      cancelled = true;
      killTree(child);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        timedOut,
        cancelled,
      });
    });
    child.stdin.on('error', () => {});
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}
