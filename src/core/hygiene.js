// Text rules for every tracked file and for any text the app generates for git
// (commit messages). Pure functions: callers supply the file list and contents.
//
// The forbidden characters are built from code points so this file passes its own rules.

/** Name of the local-only folder. Defined once here; other modules import it. */
export const LOCAL_DIR = '.internal';

const EM_DASH = String.fromCodePoint(0x2014);

/** Spellings that render as the forbidden dash: the raw character and its escapes. */
const DASH_PATTERNS = [
  { rule: 'em-dash', re: new RegExp(EM_DASH, 'g') },
  { rule: 'em-dash escape', re: new RegExp('\\\\u' + '2014|\\\\u\\{' + '2014\\}', 'gi') },
  { rule: 'em-dash entity', re: new RegExp('&m' + 'dash;|&#' + '8212;|&#x' + '2014;', 'gi') },
];

/**
 * Wording that belongs in local notes, not in public files. Matching is case-insensitive
 * and word-bounded. Owner-specific terms (names, private paths) are not listed here: they
 * are read from an optional local terms file so the public repo never contains them.
 */
const WORDING = [
  'planning',
  'the spec',
  'spec\\.md',
  'phase \\d+',
  'conversations?',
  'sessions?',
  'claude',
  'the agent',
  'handoff',
  'as (?:discussed|agreed|requested)',
  '(?:owner|we|i|user) (?:decided|asked for|wanted|requested)',
].map((w) => new RegExp(`\\b${w}\\b`, 'gi'));

/** Absolute local paths: drive letters and home folders. */
const LOCAL_PATHS = [
  /(?<![A-Za-z0-9])[A-Za-z]:[\\/]/g,
  /(?<![A-Za-z0-9])\/(?:Users|home)\/[^/\s'"`]+/g,
];

const LOCAL_DIR_RE = new RegExp(LOCAL_DIR.replace('.', '\\.'), 'gi');

/**
 * Files allowed to name the local-only folder: the ignore file, and the one module that
 * defines it plus its test. These two code files also hold the wording patterns above.
 */
const MAY_NAME_LOCAL_DIR = new Set([
  '.gitignore',
  'src/core/hygiene.js',
  'tests/unit/hygiene.test.js',
]);
const WORDING_EXEMPT = new Set(['src/core/hygiene.js', 'tests/unit/hygiene.test.js']);

/**
 * Legal text kept word for word identical across the project's repositories. It may
 * contain the dash and names the licensor, so the dash and owner-term rules skip it.
 */
const LEGAL_TEXT = new Set(['LICENSE']);

/** Data, not prose: film titles and names (for example "The Conversation") skip the wording rule. */
const DATA_FILES = new Set(['src/ui/demo/snapshot.json']);

/** The README ends with the copyright line naming the licensor, so owner terms may appear there. */
const MAY_NAME_OWNER = new Set(['LICENSE', 'README.md']);

/**
 * Normalize a repo-relative path the way Windows resolves it: forward slashes, and
 * trailing dots and spaces dropped from each segment ("name. " opens "name").
 */
export function pathSegments(p) {
  return String(p)
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.replace(/[. ]+$/, (m) => (s === m ? m : '')))
    .filter((s) => s !== '');
}

/** True when any segment of the path is the local-only folder (any case). */
export function isLocalPath(p) {
  return pathSegments(p).some((s) => s.toLowerCase() === LOCAL_DIR);
}

function lineCol(text, index) {
  const before = text.slice(0, index);
  const line = before.split('\n').length;
  const col = index - before.lastIndexOf('\n');
  return { line, col };
}

function scan(text, re, rule, out) {
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    out.push({ rule, match: m[0], ...lineCol(text, m.index) });
    if (m[0] === '') re.lastIndex++;
  }
}

/** Escape a literal term for use inside a RegExp. */
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Build matchers for owner-specific terms (one per line, '#' starts a comment).
 * Terms made of word characters only are matched as whole words.
 */
export function parseLocalTerms(text) {
  return String(text)
    .split(/\r?\n/)
    .map((l) => l.replace(/#.*/, '').trim())
    .filter(Boolean)
    .map((t) => {
      const body = escapeRe(t);
      return { term: t, re: new RegExp(/^\w+$/.test(t) ? `\\b${body}\\b` : body, 'gi') };
    });
}

/**
 * Check one piece of text. `file` is the repo-relative path (or a label such as
 * "commit message"); it selects the exemptions above.
 * Returns a list of { rule, match, line, col }.
 */
export function checkText(text, { file = '', localTerms = [] } = {}) {
  const found = [];
  const legal = LEGAL_TEXT.has(file);
  if (!legal) for (const { rule, re } of DASH_PATTERNS) scan(text, re, rule, found);
  if (!MAY_NAME_LOCAL_DIR.has(file)) scan(text, LOCAL_DIR_RE, 'local folder name', found);
  if (!WORDING_EXEMPT.has(file)) {
    if (!DATA_FILES.has(file)) for (const re of WORDING) scan(text, re, 'internal wording', found);
    for (const re of LOCAL_PATHS) scan(text, re, 'local absolute path', found);
    if (!MAY_NAME_OWNER.has(file))
      for (const { re } of localTerms) scan(text, re, 'local term', found);
  }
  return found;
}

/** Heuristic used by git: a NUL byte in the first 8 KB means binary. */
export function isBinary(buf) {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/**
 * Check a whole file set.
 * @param {string[]} files repo-relative paths that are tracked or would be tracked
 * @param {(file: string) => Buffer} read
 * @param {object} [opts]
 * @param {{term: string, re: RegExp}[]} [opts.localTerms]
 * @param {(p: string) => boolean} [opts.isIgnored] answers whether git ignores a path
 * @returns {{ file: string, rule: string, match?: string, line?: number, col?: number }[]}
 */
export function checkFiles(files, read, { localTerms = [], isIgnored } = {}) {
  const problems = [];
  for (const file of files) {
    if (isLocalPath(file)) {
      problems.push({ file, rule: 'local folder is tracked' });
      continue;
    }
    const buf = read(file);
    if (isBinary(buf)) continue;
    for (const p of checkText(buf.toString('utf8'), { file, localTerms })) {
      problems.push({ file, ...p });
    }
  }
  if (isIgnored) {
    for (const probe of [`${LOCAL_DIR}/probe`, 'data/probe', 'node_modules/probe']) {
      if (!isIgnored(probe)) problems.push({ file: probe, rule: 'path must be gitignored' });
    }
  }
  return problems;
}
