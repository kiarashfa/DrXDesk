// The single gateway to git.
//
// Read commands run freely. Write commands (add, commit, push) run only when the
// environment variable DRXDESK_ALLOW_GIT_WRITE is exactly "1", which only the desktop
// launcher sets. Every call is an argument array passed to git without a shell, with
// prompts disabled and a timeout, so a credential prompt can never hang a job.
//
// The executor is injectable: tests pass a recording fake and assert the exact argv.

import { run } from './proc.js';
import { LOCAL_DIR, checkText, pathSegments } from './hygiene.js';
import { redactUrlCredentials } from './keys.js';

export const WRITE_ENV = 'DRXDESK_ALLOW_GIT_WRITE';

const READ_TIMEOUT_MS = 30_000;
const NETWORK_TIMEOUT_MS = 120_000;
// A title plus an optional details body listing the films of a batch.
const MAX_MESSAGE = 8000;
const MAX_PATH = 400;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

/**
 * The real executor: runs git with an argument array.
 * @type {(args: string[], opts: { cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number }) =>
 *   Promise<{ code: number|null, stdout: string, stderr: string, timedOut: boolean }>}
 */
export const realExec = (args, opts) => run('git', args, opts);

export class GitError extends Error {
  /**
   * @param {string} message
   * @param {{ args?: string[], code?: number|null, stderr?: string }} [info]
   */
  constructor(message, info = {}) {
    super(message);
    this.name = 'GitError';
    Object.assign(this, info);
  }
}

export class GitWriteRefused extends GitError {
  constructor(message) {
    super(message);
    this.name = 'GitWriteRefused';
  }
}

/**
 * Validate one repo-relative path for `add` / `commit`. Returns it with forward slashes.
 * Refuses option-like and magic pathspecs, absolute paths, parent references, the .git
 * folder, the local-only folder (in any case or Windows spelling) and wildcards.
 * @param {unknown} p
 */
export function safeRepoPath(p) {
  if (typeof p !== 'string' || p === '' || p.length > MAX_PATH) {
    throw new GitWriteRefused('path must be a non-empty string of reasonable length');
  }
  if ([...p].some((ch) => ch.charCodeAt(0) < 0x20))
    throw new GitWriteRefused('path contains control characters');
  const norm = p.replace(/\\/g, '/');
  if (/^[-:]/.test(norm)) throw new GitWriteRefused(`refusing option-like path "${p}"`);
  if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) {
    throw new GitWriteRefused(`refusing absolute path "${p}"`);
  }
  if (/[*?[\]]/.test(norm)) throw new GitWriteRefused(`refusing wildcard path "${p}"`);
  // Compare in the form Windows resolves (trailing dots and spaces dropped, any case).
  for (const s of pathSegments(norm)) {
    const lower = s.toLowerCase();
    if (lower === LOCAL_DIR) throw new GitWriteRefused(`refusing local-only path "${p}"`);
    if (lower === '.git') throw new GitWriteRefused(`refusing git metadata path "${p}"`);
  }
  const segs = norm.split('/').filter((s) => s !== '');
  if (segs.length === 0) throw new GitWriteRefused(`refusing empty path "${p}"`);
  for (const s of segs) {
    if (s === '.' || s === '..') throw new GitWriteRefused(`refusing relative segment in "${p}"`);
    if (/[. ]$/.test(s) || /^ /.test(s)) {
      throw new GitWriteRefused(`refusing path with leading or trailing dot or space "${p}"`);
    }
  }
  return segs.join('/') + (norm.endsWith('/') ? '/' : '');
}

function safeName(kind, v) {
  if (typeof v !== 'string' || !NAME_RE.test(v) || v.includes('..') || v.length > 200) {
    throw new GitError(`invalid ${kind} "${v}"`);
  }
  return v;
}

/**
 * Check every path against an explicit allowlist. An allowlist entry is an exact path,
 * or a folder prefix ending in "/" that covers everything below it.
 * @param {string[]} paths
 * @param {string[]} allowed
 */
function checkAllowlist(paths, allowed) {
  if (!Array.isArray(allowed) || allowed.length === 0) {
    throw new GitWriteRefused('an explicit allowlist of paths is required');
  }
  const allow = allowed.map(safeRepoPath);
  for (const p of paths) {
    const ok = allow.some((a) => (a.endsWith('/') ? p.startsWith(a) : p === a));
    if (!ok) throw new GitWriteRefused(`path "${p}" is not in this release's allowlist`);
  }
}

function checkPaths(paths) {
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new GitWriteRefused('at least one explicit path is required');
  }
  return paths.map(safeRepoPath);
}

/**
 * Parse `git status --porcelain=v1 -z --branch` output.
 * @param {string} out
 */
export function parseStatus(out) {
  const parts = out.split('\0');
  const result = { branch: null, upstream: null, ahead: 0, behind: 0, entries: [] };
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec) continue;
    if (rec.startsWith('## ')) {
      const head = rec.slice(3);
      const m = /^(.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/.exec(head);
      if (m) {
        result.branch = m[1].startsWith('No commits yet on ') ? m[1].slice(18) : m[1];
        result.upstream = m[2] ?? null;
        const a = /ahead (\d+)/.exec(m[3] ?? '');
        const b = /behind (\d+)/.exec(m[3] ?? '');
        result.ahead = a ? Number(a[1]) : 0;
        result.behind = b ? Number(b[1]) : 0;
      }
      continue;
    }
    const xy = rec.slice(0, 2);
    const entry = { xy, path: rec.slice(3) };
    if (xy[0] === 'R' || xy[0] === 'C') entry.from = parts[++i];
    result.entries.push(entry);
  }
  return result;
}

/**
 * Parse `git diff --numstat -z` output (renames are not detected: --no-renames).
 * @param {string} out
 */
export function parseNumstat(out) {
  return out
    .split('\0')
    .filter(Boolean)
    .map((rec) => {
      const [added, deleted, ...rest] = rec.split('\t');
      const binary = added === '-';
      return {
        path: rest.join('\t'),
        added: binary ? 0 : Number(added),
        deleted: binary ? 0 : Number(deleted),
        binary,
      };
    });
}

/**
 * @param {object} opts
 * @param {string} opts.cwd the repository folder
 * @param {typeof realExec} [opts.exec] executor; tests inject a fake
 * @param {NodeJS.ProcessEnv} [opts.env] environment the write gate reads; only a fake
 *   executor may be combined with an environment other than process.env
 * @param {(s: string) => string} [opts.redact] scrubs secrets from error text
 */
export function createGit({ cwd, exec = realExec, env = process.env, redact }) {
  if (typeof cwd !== 'string' || cwd === '') throw new GitError('cwd is required');
  if (exec === realExec && env !== process.env) {
    throw new GitWriteRefused('the real git executor always reads the real environment');
  }
  const scrub = (s) => redactUrlCredentials(redact ? redact(String(s)) : s);

  const spawnEnv = (extra) => ({
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    ...extra,
  });

  async function git(
    args,
    { timeoutMs = READ_TIMEOUT_MS, okCodes = [0], read = true, maxOutput } = {},
  ) {
    // Read commands skip optional index locks so they never block the owner's own git use.
    const res = await exec(args, {
      cwd,
      env: spawnEnv(read ? { GIT_OPTIONAL_LOCKS: '0' } : {}),
      timeoutMs,
      ...(maxOutput ? { maxOutput } : {}),
    });
    if (res.timedOut) {
      throw new GitError(`git ${args.find((a) => !a.startsWith('-')) ?? ''} timed out`, { args });
    }
    if (!okCodes.includes(res.code)) {
      const stderr = scrub(res.stderr ?? '').trim();
      throw new GitError(`git failed (exit ${res.code}): ${stderr.split('\n')[0] ?? ''}`, {
        args,
        code: res.code,
        stderr,
      });
    }
    return res;
  }

  function assertWriteAllowed() {
    if (env[WRITE_ENV] !== '1') {
      throw new GitWriteRefused(
        `git write commands are disabled; they run only when ${WRITE_ENV}=1 is set by the launcher`,
      );
    }
  }

  return {
    cwd,

    /** Whether write commands would run (the gate, read at call time). */
    writesAllowed: () => env[WRITE_ENV] === '1',

    // ---- read ----

    async status() {
      const r = await git([
        '-c',
        'core.quotepath=off',
        'status',
        '--porcelain=v1',
        '-z',
        '--branch',
        '--untracked-files=all',
      ]);
      return parseStatus(r.stdout);
    },

    async currentBranch() {
      const r = await git(['rev-parse', '--abbrev-ref', 'HEAD']);
      return r.stdout.trim();
    },

    /** @param {string} ref */
    async revParse(ref) {
      const r = await git(['rev-parse', '--verify', '--end-of-options', safeName('ref', ref)]);
      return r.stdout.trim();
    },

    /**
     * Commits on `left` but not `right`, and the reverse.
     * @param {string} [left]
     * @param {string} [right]
     */
    async aheadBehind(left = 'HEAD', right = 'origin/main') {
      const range = `${safeName('ref', left)}...${safeName('ref', right)}`;
      const r = await git(['rev-list', '--left-right', '--count', range]);
      const [ahead, behind] = r.stdout.trim().split(/\s+/).map(Number);
      return { ahead, behind };
    },

    /** Changes of the working tree against HEAD, per file. */
    async diffStat() {
      const r = await git([
        '-c',
        'core.quotepath=off',
        'diff',
        '--numstat',
        '-z',
        '--no-renames',
        'HEAD',
      ]);
      return parseNumstat(r.stdout);
    },

    async lastCommit() {
      const r = await git(['log', '-1', '--format=%H%x00%s%x00%cI']);
      const [hash, subject, date] = r.stdout.trim().split('\0');
      return { hash, subject, date };
    },

    /**
     * A file's content at HEAD, or null when HEAD does not have it.
     * @param {string} p repo-relative path
     * @param {{ maxBytes?: number }} [opts]
     */
    async showFile(p, { maxBytes = 128 * 1024 * 1024 } = {}) {
      const rel = safeRepoPath(p);
      const r = await git(['--literal-pathspecs', 'show', `HEAD:${rel}`], {
        okCodes: [0, 128],
        maxOutput: maxBytes,
        timeoutMs: 120_000,
      });
      if (r.code !== 0) return null;
      if (Buffer.byteLength(r.stdout) >= maxBytes)
        throw new GitError(`${rel} is too large to read`);
      return r.stdout;
    },

    /** Size of the object store in bytes (packed plus loose objects). */
    async packSize() {
      const r = await git(['count-objects', '-v']);
      const kib = (name) => Number(r.stdout.match(new RegExp(`^${name}: (\\d+)`, 'm'))?.[1] ?? 0);
      return (kib('size-pack') + kib('size')) * 1024;
    },

    /** Tracked files plus untracked files that are not ignored. */
    async listFiles() {
      const r = await git([
        '-c',
        'core.quotepath=off',
        'ls-files',
        '-z',
        '--cached',
        '--others',
        '--exclude-standard',
      ]);
      return [...new Set(r.stdout.split('\0').filter(Boolean))];
    },

    /** @param {string} p repo-relative path */
    async isIgnored(p) {
      const r = await git(['check-ignore', '-q', '--no-index', '--', p], { okCodes: [0, 1] });
      return r.code === 0;
    },

    /** @param {string} [remote] */
    async remoteUrl(remote = 'origin') {
      const r = await git(['remote', 'get-url', safeName('remote', remote)]);
      return scrub(r.stdout.trim());
    },

    /**
     * Update the remote-tracking ref of one branch. Touches neither the working tree
     * nor local branches, so it is not gated.
     * @param {string} [remote]
     * @param {string} [branch]
     */
    async fetch(remote = 'origin', branch = 'main') {
      const rm = safeName('remote', remote);
      const b = safeName('branch', branch);
      await git(['fetch', '--quiet', '--no-tags', rm, `refs/heads/${b}:refs/remotes/${rm}/${b}`], {
        timeoutMs: NETWORK_TIMEOUT_MS,
        read: false,
      });
    },

    // ---- write (gated) ----

    /**
     * Stage explicit paths. Every path must be covered by `allowed`.
     * @param {string[]} paths
     * @param {{ allowed: string[] }} opts
     */
    async add(paths, { allowed } = {}) {
      assertWriteAllowed();
      const list = checkPaths(paths);
      checkAllowlist(list, allowed);
      await git(['--literal-pathspecs', 'add', '--', ...list], { read: false });
    },

    /**
     * Commit only the given paths (`--only`), so anything else that happens to be
     * staged stays out of the commit.
     * @param {string} message
     * @param {string[]} paths
     * @param {{ allowed: string[] }} opts
     */
    async commit(message, paths, { allowed } = {}) {
      assertWriteAllowed();
      if (typeof message !== 'string' || message.trim() === '' || message.length > MAX_MESSAGE) {
        throw new GitWriteRefused(`commit message must be 1 to ${MAX_MESSAGE} characters`);
      }
      if (message.includes('\0')) throw new GitWriteRefused('commit message contains NUL');
      const issues = checkText(message, { file: 'commit message' });
      if (issues.length) {
        throw new GitWriteRefused(
          `commit message rejected: ${issues[0].rule} "${issues[0].match}"`,
        );
      }
      const list = checkPaths(paths);
      checkAllowlist(list, allowed);
      const r = await git(
        ['--literal-pathspecs', 'commit', '--only', '-m', message.trim(), '--', ...list],
        { read: false },
      );
      return r.stdout;
    },

    /**
     * Push one branch to the same branch on the remote. Never forced, never tags.
     * @param {string} [remote]
     * @param {string} [branch]
     */
    async push(remote = 'origin', branch = 'main') {
      assertWriteAllowed();
      const rm = safeName('remote', remote);
      const b = safeName('branch', branch);
      const r = await git(['push', '--porcelain', rm, `refs/heads/${b}:refs/heads/${b}`], {
        timeoutMs: NETWORK_TIMEOUT_MS,
        read: false,
      });
      return r.stdout;
    },
  };
}
