// A small stand-in for git over fixture folders, for release tests and rehearsals. It keeps a HEAD
// snapshot of each folder's files, so status, show, commit and push behave like the
// real thing for the commands the git seam sends, and it records every argv in order.
// Nothing here ever runs the real git.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const hash = (buf) => createHash('sha1').update(buf).digest('hex');

function walk(root, ignore) {
  const out = new Map();
  const go = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (ignore.some((p) => rel === p.replace(/\/$/, '') || rel.startsWith(p))) continue;
      if (e.isDirectory()) go(abs);
      else if (e.isFile()) out.set(rel, readFileSync(abs));
    }
  };
  go(root);
  return out;
}

/**
 * @param {Record<string, { ignore?: string[], url?: string, branch?: string }>} repos
 *   by folder
 */
export function createFakeGit(repos) {
  const state = new Map();
  for (const [cwd, opts] of Object.entries(repos)) {
    const ignore = opts.ignore ?? [];
    state.set(path.resolve(cwd), {
      ignore,
      url: opts.url ?? 'https://github.com/owner/repo.git',
      branch: opts.branch ?? 'main',
      head: walk(cwd, ignore),
      commits: [{ sha: hash(`root:${cwd}`), subject: 'Initial' }],
      pushed: 0, // index of the commit origin/main points at
      remoteAhead: 0, // commits on origin the local repo does not have
      staged: new Set(),
    });
  }
  const calls = [];
  const fail = []; // [{ match: (cwd, args) => boolean, code, stderr }]

  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '', timedOut: false, cancelled: false });
  const err = (code, stderr) => ({ code, stdout: '', stderr, timedOut: false, cancelled: false });

  function statusOf(s, cwd) {
    const work = walk(cwd, s.ignore);
    const entries = [];
    for (const [p, buf] of work) {
      if (!s.head.has(p)) entries.push(['??', p]);
      else if (hash(s.head.get(p)) !== hash(buf)) entries.push([' M', p]);
    }
    for (const p of s.head.keys()) if (!work.has(p)) entries.push([' D', p]);
    return entries.sort((a, b) => a[1].localeCompare(b[1]));
  }

  async function exec(args, { cwd }) {
    const key = path.resolve(cwd);
    calls.push({ cwd: key, args: [...args] });
    const s = state.get(key);
    if (!s) return err(128, 'fatal: not a git repository');
    for (const f of fail)
      if (f.match(key, args)) return err(f.code ?? 1, f.stderr ?? 'fatal: failed');
    const a = args.filter((x) => x !== '--literal-pathspecs');
    const cmd = a[0] === '-c' ? a[2] : a[0];
    const ahead = s.commits.length - 1 - s.pushed;
    switch (cmd) {
      case 'status': {
        const track =
          ahead || s.remoteAhead
            ? ` [${[ahead && `ahead ${ahead}`, s.remoteAhead && `behind ${s.remoteAhead}`].filter(Boolean).join(', ')}]`
            : '';
        const lines = [`## ${s.branch}...origin/${s.branch}${track}`];
        for (const [xy, p] of statusOf(s, key)) lines.push(`${xy} ${p}`);
        return ok(lines.join('\0') + '\0');
      }
      case 'fetch':
        return ok();
      case 'rev-list':
        return ok(`${ahead}\t${s.remoteAhead}\n`);
      case 'rev-parse':
        return ok(`${s.commits.at(-1).sha}\n`);
      case 'log':
        return ok(
          `${s.commits.at(-1).sha}\0${s.commits.at(-1).subject}\0${new Date(0).toISOString()}\n`,
        );
      case 'show': {
        const p = a[1].replace(/^HEAD:/, '');
        return s.head.has(p)
          ? ok(s.head.get(p).toString('utf8'))
          : err(128, `fatal: path '${p}' does not exist`);
      }
      case 'remote':
        return ok(`${s.url}\n`);
      case 'count-objects':
        return ok('count: 0\nsize: 0\nsize-pack: 100\n');
      case 'add': {
        const paths = a.slice(a.indexOf('--') + 1);
        for (const p of paths) {
          if (!existsSync(path.join(key, p)) && !s.head.has(p))
            return err(128, `fatal: pathspec '${p}' did not match any files`);
          s.staged.add(p);
        }
        return ok();
      }
      case 'commit': {
        const msg = a[a.indexOf('-m') + 1];
        const paths = a.slice(a.indexOf('--') + 1);
        const changed = new Set(statusOf(s, key).map((e) => e[1]));
        if (!paths.some((p) => changed.has(p))) return err(1, 'nothing to commit');
        for (const p of paths) {
          const abs = path.join(key, p);
          if (existsSync(abs) && statSync(abs).isFile()) s.head.set(p, readFileSync(abs));
          else s.head.delete(p);
          s.staged.delete(p);
        }
        s.commits.push({
          sha: hash(`${s.commits.length}:${msg}:${paths.join(',')}`),
          subject: msg.split('\n')[0],
          message: msg,
          paths,
        });
        return ok(`[main ${s.commits.at(-1).sha.slice(0, 7)}] ${msg.split('\n')[0]}\n`);
      }
      case 'push':
        if (s.remoteAhead) return err(1, '! [rejected] main -> main (fetch first)');
        s.pushed = s.commits.length - 1;
        return ok('To origin\n=\trefs/heads/main:refs/heads/main\t[up to date]\nDone\n');
      default:
        return err(1, `fake git does not know "${cmd}"`);
    }
  }

  return {
    exec,
    calls,
    fail,
    repo: (cwd) => state.get(path.resolve(cwd)),
    /** Write commands in order, as "<folder name> <command> <args after it>". */
    writes: () =>
      calls
        .filter((c) => c.args.some((x) => ['add', 'commit', 'push'].includes(x)))
        .map((c) => [path.basename(c.cwd), ...c.args.filter((x) => x !== '--literal-pathspecs')]),
  };
}
