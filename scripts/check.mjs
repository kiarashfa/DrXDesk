// Text hygiene for every file git tracks or would track:
//   - no em-dash (the character or its escapes),
//   - the local-only folder is ignored and none of its files are tracked,
//   - no internal wording, absolute local paths or owner-specific terms.
// Owner-specific terms are optional, one per line, in a local terms file inside the
// local-only folder (hygiene-terms.txt), so they are never part of the public repo.
// Exits with code 1 and a list of findings when anything fails.

import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { DESK_ROOT } from '../src/core/config.js';
import { createGit } from '../src/core/git.js';
import { LOCAL_DIR, checkFiles, parseLocalTerms } from '../src/core/hygiene.js';

const root = DESK_ROOT;
const git = createGit({ cwd: root });

const termsFile = path.join(root, LOCAL_DIR, 'hygiene-terms.txt');
const localTerms = existsSync(termsFile) ? parseLocalTerms(readFileSync(termsFile, 'utf8')) : [];

// Tracked files deleted in the working tree (not committed yet) have nothing to check.
const files = (await git.listFiles()).filter((f) => existsSync(path.join(root, f)));
const ignored = new Map();
for (const probe of [`${LOCAL_DIR}/probe`, 'data/probe', 'node_modules/probe']) {
  ignored.set(probe, await git.isIgnored(probe));
}

const problems = checkFiles(files, (f) => readFileSync(path.join(root, f)), {
  localTerms,
  isIgnored: (p) => ignored.get(p) === true,
});

if (problems.length) {
  for (const p of problems) {
    const where = p.line ? `${p.file}:${p.line}:${p.col}` : p.file;
    console.error(`${where}  ${p.rule}${p.match ? `: "${p.match}"` : ''}`);
  }
  console.error(`\ncheck: ${problems.length} problem(s) in ${files.length} files`);
  process.exit(1);
}
console.log(`check: ${files.length} files clean (${localTerms.length} local term(s) applied)`);
