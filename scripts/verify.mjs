// Every gate in one command, in order, with a summary at the end.
//
//   npm run verify                  everything
//   npm run verify -- --quick       without the browser tests and the real-data parity
//   npm run verify -- --no-parity   without the real-data parity
//
// Tools run through node on their script paths (no npm.cmd, no shell strings). The
// real-data parity reads the sibling repos and writes only to the OS temp folder; it is
// skipped when they are not checked out next to DrXDesk.

import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DESK_ROOT, loadConfig } from '../src/core/config.js';
import { WRITE_ENV } from '../src/core/git.js';
import { run } from '../src/core/proc.js';

const args = process.argv.slice(2);
const quick = args.includes('--quick');
const parity = !quick && !args.includes('--no-parity');

if (process.env[WRITE_ENV] !== undefined) {
  console.error(`${WRITE_ENV} is set; unset it before running the gates.`);
  process.exit(1);
}

const bin = (...p) => path.join(DESK_ROOT, 'node_modules', ...p);
const VITEST = bin('vitest', 'vitest.mjs');
const PRETTIER = bin('prettier', 'bin', 'prettier.cjs');
const ESLINT = bin('eslint', 'bin', 'eslint.js');
const VITE = bin('vite', 'bin', 'vite.js');
const PLAYWRIGHT = bin('@playwright', 'test', 'cli.js');
const vitest = (files) => [VITEST, 'run', '--config', 'config/vite.config.js', ...files];

// Test files per gate of the build plan's section 8; any file not listed runs under "Other".
const GROUPS = [
  ['8.1, 8.3', 'Ratings format, round trip, ratings routes', ['ratings-contract', 'ratings-api']],
  ['8.4', 'Apply safety (kill at each step, undo)', ['apply']],
  ['8.5', 'Frames pipeline (resume, verify, dedupe, groups, publish)', ['pipeline', 'frames-api']],
  ['8.6', 'Security (local server, git gate)', ['server-security', 'git']],
  ['8.7, 8.8', 'Release and churn check', ['release', 'release-api']],
  ['8.10, 7', 'Text checks, core, jobs, Windows', ['hygiene', 'core', 'jobs', 'windows']],
];
const listed = new Set(GROUPS.flatMap((g) => g[2]));
const others = readdirSync(path.join(DESK_ROOT, 'tests', 'unit'))
  .filter((f) => f.endsWith('.test.js'))
  .map((f) => f.replace(/\.test\.js$/, ''))
  .filter((f) => !listed.has(f));
if (others.length) GROUPS.push(['-', 'Other tests', others]);

const steps = [
  [
    '8.10',
    'Text hygiene (no long dashes, no private wording)',
    [path.join(DESK_ROOT, 'scripts', 'check.mjs')],
  ],
  ['-', 'Formatting', [PRETTIER, '--check', 'config', 'scripts', 'src', 'tests']],
  [
    '-',
    'Lint',
    [ESLINT, '--config', 'config/eslint.config.js', 'config', 'scripts', 'src', 'tests'],
  ],
  ...GROUPS.map(([gate, label, files]) => [
    gate,
    label,
    vitest(files.map((f) => `tests/unit/${f}.test.js`)),
  ]),
];
steps.push([
  '-',
  'App icons match their config',
  [path.join(DESK_ROOT, 'scripts', 'brand', 'icons.mjs'), '--check'],
]);
if (!quick) {
  steps.push(['-', 'Build the interface', [VITE, 'build', '--config', 'config/vite.config.js']]);
  steps.push([
    '-',
    'Build the online demo',
    [VITE, 'build', '--config', 'config/vite.config.js', '--mode', 'demo'],
  ]);
  steps.push([
    '8.9',
    'Browser tests (scoring, frames, release, accessibility, demo)',
    [PLAYWRIGHT, 'test', '--config', 'tests/e2e/playwright.config.ts'],
  ]);
}

const results = [];
async function step(gate, label, argv) {
  const t0 = Date.now();
  process.stdout.write(`\n== ${label}\n`);
  const r = await run(process.execPath, argv, {
    cwd: DESK_ROOT,
    timeoutMs: 20 * 60_000,
    onLine: (_s, line) => process.stdout.write(`   ${line}\n`),
  });
  results.push({ gate, label, ok: r.code === 0, s: (Date.now() - t0) / 1000 });
}

for (const [gate, label, argv] of steps) await step(gate, label, argv);

if (parity) {
  const config = await loadConfig().catch(() => null);
  if (config && existsSync(path.join(config.mediaRepo, 'stills-ledger.jsonl'))) {
    await step('8.5, 6.5', 'Frames parity with the real data (read-only)', [
      path.join(DESK_ROOT, 'scripts', 'frames-parity.mjs'),
    ]);
  } else {
    results.push({
      gate: '8.5, 6.5',
      label: 'Frames parity: frame host not found, skipped',
      ok: true,
      s: 0,
      skipped: true,
    });
  }
}

console.log('\nSummary');
console.log('  8.1, 8.2  Excel parity and migration report: done once when Excel was retired');
for (const r of results) {
  const mark = r.skipped ? 'skip' : r.ok ? ' ok ' : 'FAIL';
  console.log(`  ${mark}  ${r.gate.padEnd(9)} ${r.label}  (${r.s.toFixed(0)} s)`);
}
const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `\n${failed.length} gate(s) failed` : '\nAll gates passed');
process.exit(failed.length ? 1 : 0);
