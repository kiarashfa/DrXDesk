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
 * Run a command to completion.
 * @param {string} cmd executable (resolved through PATH, no shell)
 * @param {string[]} args
 * @param {object} [opts]
 * @param {string} [opts.cwd]
 * @param {NodeJS.ProcessEnv} [opts.env]
 * @param {number} [opts.timeoutMs] default 60 s
 * @param {string} [opts.input] written to stdin, which is then closed
 * @param {number} [opts.maxOutput] bytes kept per stream, default 16 MB
 * @returns {Promise<{ code: number|null, stdout: string, stderr: string, timedOut: boolean }>}
 */
export function run(cmd, args, opts = {}) {
  const { cwd, env = process.env, timeoutMs = 60_000, input, maxOutput = 16 * 1024 * 1024 } = opts;
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) {
    return Promise.reject(new TypeError('args must be an array of strings'));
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
    let outBytes = 0;
    let errBytes = 0;
    let timedOut = false;
    child.stdout.on('data', (d) => {
      if (outBytes < maxOutput) out.push(d);
      outBytes += d.length;
    });
    child.stderr.on('data', (d) => {
      if (errBytes < maxOutput) err.push(d);
      errBytes += d.length;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        timedOut,
      });
    });
    child.stdin.on('error', () => {});
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}
