import { describe, it, expect } from 'vitest';
import {
  createGit,
  realExec,
  safeRepoPath,
  parseStatus,
  parseNumstat,
  GitWriteRefused,
  WRITE_ENV,
} from '../../src/core/git.js';
import { LOCAL_DIR } from '../../src/core/hygiene.js';

const OPEN = { [WRITE_ENV]: '1' };
const DASH = String.fromCodePoint(0x2014);

/** Recording fake executor: answers from a queue, records every call. */
function fakeExec(answers = []) {
  const calls = [];
  const exec = async (args, opts) => {
    calls.push({ args, opts });
    const a = answers.shift() ?? {};
    return { code: 0, stdout: '', stderr: '', timedOut: false, ...a };
  };
  return { exec, calls };
}

describe('write gate', () => {
  it('refuses every write command without the variable, before spawning anything', async () => {
    const { exec, calls } = fakeExec();
    const git = createGit({ cwd: '/repo', exec, env: {} });
    const allowed = ['stills.json'];
    await expect(git.add(['stills.json'], { allowed })).rejects.toBeInstanceOf(GitWriteRefused);
    await expect(git.commit('Add film', ['stills.json'], { allowed })).rejects.toBeInstanceOf(
      GitWriteRefused,
    );
    await expect(git.push()).rejects.toBeInstanceOf(GitWriteRefused);
    expect(calls).toHaveLength(0);
  });

  it('accepts only the exact value "1"', async () => {
    for (const v of ['true', 'yes', ' 1', '1 ', '0', '']) {
      const { exec, calls } = fakeExec();
      const git = createGit({ cwd: '/repo', exec, env: { [WRITE_ENV]: v } });
      await expect(git.push()).rejects.toBeInstanceOf(GitWriteRefused);
      expect(calls).toHaveLength(0);
    }
  });

  it('refuses writes with the real executor in this test environment', async () => {
    expect(process.env[WRITE_ENV]).toBeUndefined();
    const git = createGit({ cwd: process.cwd() });
    await expect(git.push()).rejects.toThrow(/disabled/);
    await expect(git.add(['package.json'], { allowed: ['package.json'] })).rejects.toThrow(
      /disabled/,
    );
  });

  it('never lets the real executor read an injected environment', () => {
    expect(() => createGit({ cwd: '/repo', exec: realExec, env: OPEN })).toThrow(GitWriteRefused);
  });

  it('reads the variable at call time, not at creation', async () => {
    const env = {};
    const { exec, calls } = fakeExec();
    const git = createGit({ cwd: '/repo', exec, env });
    await expect(git.push()).rejects.toBeInstanceOf(GitWriteRefused);
    env[WRITE_ENV] = '1';
    await git.push();
    delete env[WRITE_ENV];
    await expect(git.push()).rejects.toBeInstanceOf(GitWriteRefused);
    expect(calls).toHaveLength(1);
  });
});

describe('exact argv', () => {
  it('add, commit, push', async () => {
    const { exec, calls } = fakeExec();
    const git = createGit({ cwd: '/repo', exec, env: OPEN });
    const allowed = ['stills/603/', 'stills.json', 'stills-ledger.jsonl'];
    const paths = [
      'stills/603/058.avif',
      'stills/603/058-640.avif',
      'stills.json',
      'stills-ledger.jsonl',
    ];
    await git.add(paths, { allowed });
    await git.commit('Add frames: The Matrix (1999)', paths, { allowed });
    await git.push('origin', 'main');
    expect(calls.map((c) => c.args)).toEqual([
      ['--literal-pathspecs', 'add', '--', ...paths],
      [
        '--literal-pathspecs',
        'commit',
        '--only',
        '-m',
        'Add frames: The Matrix (1999)',
        '--',
        ...paths,
      ],
      ['push', '--porcelain', 'origin', 'refs/heads/main:refs/heads/main'],
    ]);
    for (const c of calls) expect(c.opts.cwd).toBe('/repo');
  });

  it('read commands', async () => {
    const { exec, calls } = fakeExec([
      { stdout: '## main...origin/main [ahead 1, behind 2]\0 M data/ratings.json\0' },
      { stdout: 'main\n' },
      { stdout: '1\t2\n' },
      { stdout: '3\t1\tdata/ratings.json\0' },
      { stdout: 'abc\0Add film\0' + '2026-11-28T10:00:00+01:00\n' },
      { stdout: 'a.js\0b.js\0' },
      { code: 1 },
      { stdout: 'https://github.com/example/repo.git\n' },
      { stdout: 'abc\n' },
    ]);
    const git = createGit({ cwd: '/repo', exec, env: {} });
    const st = await git.status();
    expect(st).toMatchObject({ branch: 'main', upstream: 'origin/main', ahead: 1, behind: 2 });
    expect(st.entries).toEqual([{ xy: ' M', path: 'data/ratings.json' }]);
    expect(await git.currentBranch()).toBe('main');
    expect(await git.aheadBehind()).toEqual({ ahead: 1, behind: 2 });
    expect(await git.diffStat()).toEqual([
      { path: 'data/ratings.json', added: 3, deleted: 1, binary: false },
    ]);
    expect((await git.lastCommit()).subject).toBe('Add film');
    expect(await git.listFiles()).toEqual(['a.js', 'b.js']);
    expect(await git.isIgnored('x')).toBe(false);
    expect(await git.remoteUrl()).toBe('https://github.com/example/repo.git');
    expect(await git.revParse('HEAD')).toBe('abc');
    expect(calls.map((c) => c.args)).toEqual([
      [
        '-c',
        'core.quotepath=off',
        'status',
        '--porcelain=v1',
        '-z',
        '--branch',
        '--untracked-files=all',
      ],
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      ['rev-list', '--left-right', '--count', 'HEAD...origin/main'],
      ['-c', 'core.quotepath=off', 'diff', '--numstat', '-z', '--no-renames', 'HEAD'],
      ['log', '-1', '--format=%H%x00%s%x00%cI'],
      ['-c', 'core.quotepath=off', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      ['check-ignore', '-q', '--no-index', '--', 'x'],
      ['remote', 'get-url', 'origin'],
      ['rev-parse', '--verify', '--end-of-options', 'HEAD'],
    ]);
  });

  it('fetch updates only the remote-tracking ref and is not gated', async () => {
    const { exec, calls } = fakeExec();
    const git = createGit({ cwd: '/repo', exec, env: {} });
    await git.fetch();
    expect(calls[0].args).toEqual([
      'fetch',
      '--quiet',
      '--no-tags',
      'origin',
      'refs/heads/main:refs/remotes/origin/main',
    ]);
  });

  it('every spawn disables prompts and carries a timeout', async () => {
    const { exec, calls } = fakeExec();
    const git = createGit({ cwd: '/repo', exec, env: OPEN });
    await git.status().catch(() => {});
    await git.push();
    for (const c of calls) {
      expect(c.opts.env.GIT_TERMINAL_PROMPT).toBe('0');
      expect(c.opts.env.GCM_INTERACTIVE).toBe('never');
      expect(c.opts.timeoutMs).toBeGreaterThan(0);
    }
    expect(calls[0].opts.env.GIT_OPTIONAL_LOCKS).toBe('0');
    expect(calls[1].opts.env.GIT_OPTIONAL_LOCKS).toBeUndefined();
  });

  it('rejects option-like remote and branch names', async () => {
    const { exec, calls } = fakeExec();
    const git = createGit({ cwd: '/repo', exec, env: OPEN });
    await expect(git.push('--force')).rejects.toThrow(/invalid remote/);
    await expect(git.push('origin', '-f')).rejects.toThrow(/invalid branch/);
    await expect(git.push('origin', 'main:other')).rejects.toThrow(/invalid branch/);
    await expect(git.revParse('--all')).rejects.toThrow(/invalid ref/);
    expect(calls).toHaveLength(0);
  });
});

describe('paths and allowlists', () => {
  const local = [
    LOCAL_DIR,
    `${LOCAL_DIR}/`,
    `${LOCAL_DIR}/notes.md`,
    `docs/${LOCAL_DIR}/x`,
    `${LOCAL_DIR.toUpperCase()}/x`,
    `${LOCAL_DIR}./x`,
    `${LOCAL_DIR} /x`,
    `${LOCAL_DIR}\\notes.md`,
  ];

  it.each(local)('refuses the local-only folder: %s', async (p) => {
    expect(() => safeRepoPath(p)).toThrow(/local-only/);
    const { exec, calls } = fakeExec();
    const git = createGit({ cwd: '/repo', exec, env: OPEN });
    await expect(git.add([p], { allowed: [p] })).rejects.toBeInstanceOf(GitWriteRefused);
    expect(calls).toHaveLength(0);
  });

  it('refuses the local-only folder even when an allowlist names it', async () => {
    const { exec, calls } = fakeExec();
    const git = createGit({ cwd: '/repo', exec, env: OPEN });
    await expect(
      git.commit('Add film', ['a.json', `${LOCAL_DIR}/x`], {
        allowed: ['a.json', `${LOCAL_DIR}/`],
      }),
    ).rejects.toThrow(/local-only/);
    expect(calls).toHaveLength(0);
  });

  const drive = 'C' + ':';
  it.each([
    ['-A', /option-like/],
    ['--all', /option-like/],
    [':/', /option-like/],
    ['.', /relative segment/],
    ['./', /relative segment/],
    ['../DrXRates/x', /relative segment/],
    ['a/../../b', /relative segment/],
    ['/etc/passwd', /absolute/],
    [`${drive}/x`, /absolute/],
    [`${drive}x`, /absolute/],
    ['stills/*', /wildcard/],
    ['stills/[ab]', /wildcard/],
    ['.git/config', /git metadata/],
    ['a/.GIT/x', /git metadata/],
    ['name.', /trailing dot/],
    ['dir /x', /trailing dot or space/],
    ['', /non-empty/],
    ['a\nb', /control/],
  ])('refuses %j', (p, re) => {
    expect(() => safeRepoPath(p)).toThrow(re);
  });

  it('normalizes separators', () => {
    expect(safeRepoPath('stills\\603\\001.avif')).toBe('stills/603/001.avif');
    expect(safeRepoPath('stills/603/')).toBe('stills/603/');
  });

  it('requires an allowlist and enforces it', async () => {
    const { exec, calls } = fakeExec();
    const git = createGit({ cwd: '/repo', exec, env: OPEN });
    await expect(git.add(['stills.json'])).rejects.toThrow(/allowlist/);
    await expect(git.add(['stills.json'], { allowed: [] })).rejects.toThrow(/allowlist/);
    await expect(git.add(['README.md'], { allowed: ['stills.json', 'stills/'] })).rejects.toThrow(
      /not in this release's allowlist/,
    );
    await expect(git.add(['stills-x/1.avif'], { allowed: ['stills/'] })).rejects.toThrow(
      /allowlist/,
    );
    await expect(git.add(['stills.json.bak'], { allowed: ['stills.json'] })).rejects.toThrow(
      /allowlist/,
    );
    await expect(git.add([], { allowed: ['stills.json'] })).rejects.toThrow(/at least one/);
    expect(calls).toHaveLength(0);
    await git.add(['stills/603/001.avif'], { allowed: ['stills/'] });
    expect(calls).toHaveLength(1);
  });
});

describe('commit messages', () => {
  it.each([
    ['', /1 to/],
    ['   ', /1 to/],
    ['x'.repeat(8001), /1 to/],
    [`Add film ${DASH} Title`, /em-dash/],
    // Assembled so this file itself passes the wording check.
    ['Update after plan' + 'ning', /internal wording/],
  ])('refuses %j', async (msg, re) => {
    const { exec, calls } = fakeExec();
    const git = createGit({ cwd: '/repo', exec, env: OPEN });
    await expect(git.commit(msg, ['a.json'], { allowed: ['a.json'] })).rejects.toThrow(re);
    expect(calls).toHaveLength(0);
  });
});

describe('errors', () => {
  it('scrubs credentials and secrets from git stderr', async () => {
    const { exec } = fakeExec([
      {
        code: 128,
        stderr:
          'fatal: unable to access https://user:ghp_secretvalue@github.com/x.git: token-abcdef',
      },
    ]);
    const git = createGit({
      cwd: '/repo',
      exec,
      env: OPEN,
      redact: (s) => s.split('token-abcdef').join('[redacted]'),
    });
    const err = await git.push().catch((e) => e);
    expect(err.message).not.toContain('ghp_secretvalue');
    expect(err.stderr).not.toContain('ghp_secretvalue');
    expect(err.stderr).not.toContain('token-abcdef');
  });

  it('reports a timeout', async () => {
    const { exec } = fakeExec([{ timedOut: true, code: null }]);
    const git = createGit({ cwd: '/repo', exec, env: {} });
    await expect(git.status()).rejects.toThrow(/timed out/);
  });
});

describe('parsers', () => {
  it('status with renames, untracked files and no upstream', () => {
    const st = parseStatus('## main\0R  new.json\0old.json\0?? stills/1/001.avif\0');
    expect(st.branch).toBe('main');
    expect(st.upstream).toBeNull();
    expect(st.entries).toEqual([
      { xy: 'R ', path: 'new.json', from: 'old.json' },
      { xy: '??', path: 'stills/1/001.avif' },
    ]);
  });

  it('numstat with binary files and unusual names', () => {
    expect(parseNumstat('-\t-\tstills/1/001.avif\x002\t0\ta: b|c.json\0')).toEqual([
      { path: 'stills/1/001.avif', added: 0, deleted: 0, binary: true },
      { path: 'a: b|c.json', added: 2, deleted: 0, binary: false },
    ]);
  });
});

describe('real executor, read-only', () => {
  it('lists this repository and sees the local-only folder as ignored', async () => {
    const git = createGit({ cwd: process.cwd() });
    const files = await git.listFiles();
    expect(files).toContain('package.json');
    expect(files.some((f) => f.startsWith(LOCAL_DIR))).toBe(false);
    expect(await git.isIgnored(`${LOCAL_DIR}/x`)).toBe(true);
    expect(await git.isIgnored('src/core/git.js')).toBe(false);
  });
});
