import { describe, it, expect } from 'vitest';
import {
  LOCAL_DIR,
  checkText,
  checkFiles,
  parseLocalTerms,
  isLocalPath,
  isBinary,
} from '../../src/core/hygiene.js';

const DASH = String.fromCodePoint(0x2014);
const rules = (text, opts) => checkText(text, opts).map((p) => p.rule);

describe('dash rule', () => {
  it('flags the character with its position', () => {
    expect(checkText(`one\ntwo ${DASH} three`)).toEqual([
      { rule: 'em-dash', match: DASH, line: 2, col: 5 },
    ]);
  });

  it('flags escapes and HTML entities', () => {
    // Assembled from pieces so this file passes its own check.
    const u = '\\u';
    const code = '20' + '14';
    expect(rules(`"${u}${code}"`)).toEqual(['em-dash escape']);
    expect(rules(`"${u}{${code}}"`)).toEqual(['em-dash escape']);
    expect(rules(`a &m${'dash'}; b`)).toEqual(['em-dash entity']);
    expect(rules(`a &#82${'12'}; b &#x${code};`)).toEqual(['em-dash entity', 'em-dash entity']);
  });

  it('allows hyphens and en-dashes', () => {
    expect(rules('1999-2004, pages 3–4, well-known')).toEqual([]);
  });

  it('applies to every file except the license text', () => {
    expect(rules(DASH, { file: 'src/core/hygiene.js' })).toEqual(['em-dash']);
    expect(rules(DASH, { file: 'README.md' })).toEqual(['em-dash']);
    expect(rules(DASH, { file: 'docs/LICENSE' })).toEqual(['em-dash']);
    expect(rules(DASH, { file: 'LICENSE' })).toEqual([]);
  });

  it('the license is still checked for wording and the local folder name', () => {
    expect(rules('planning', { file: 'LICENSE' })).toEqual(['internal wording']);
    expect(rules(`${LOCAL_DIR}/x`, { file: 'LICENSE' })).toEqual(['local folder name']);
    const terms = parseLocalTerms('SomeName');
    expect(rules('SomeName', { file: 'LICENSE', localTerms: terms })).toEqual([]);
    expect(rules('SomeName', { file: 'docs/README.md', localTerms: terms })).toEqual([
      'local term',
    ]);
  });

  it('the README may name the owner (its copyright line) but keeps every other rule', () => {
    const terms = parseLocalTerms('SomeName');
    expect(rules('SomeName', { file: 'README.md', localTerms: terms })).toEqual([]);
    expect(rules(DASH, { file: 'README.md' })).toEqual(['em-dash']);
    expect(rules('planning', { file: 'README.md' })).toEqual(['internal wording']);
  });

  it('the demo data skips only the wording rule (film titles such as The Conversation)', () => {
    const data = 'src/ui/demo/snapshot.json';
    expect(rules('The Conversation', { file: data })).toEqual([]);
    expect(rules(DASH, { file: data })).toEqual(['em-dash']);
    expect(rules(`${LOCAL_DIR}/x`, { file: data })).toEqual(['local folder name']);
    expect(rules('SomeName', { file: data, localTerms: parseLocalTerms('SomeName') })).toEqual([
      'local term',
    ]);
  });
});

describe('wording and paths', () => {
  it.each([
    'as discussed above',
    'see the spec',
    'SPEC.md',
    'done in phase 3',
    'from the conversation',
    'Claude wrote this',
    'the owner decided to',
    'per the handoff',
    'planning notes',
    'session',
  ])('flags %j', (t) => {
    expect(rules(t)).toContain('internal wording');
  });

  it.each([
    'Specification of the HTTP API',
    'User-Agent header',
    'repo owner and name from the origin URL',
    'specific phases of the moon',
    'C: 4 | 4 | 4 | 4 | 2 ~ 3.6',
    'https://example.com/Users/list',
    'file:///tmp/x',
  ])('does not flag %j', (t) => {
    expect(rules(t)).toEqual([]);
  });

  it('flags absolute local paths', () => {
    expect(rules('C' + ':\\Users\\x')).toEqual(['local absolute path']);
    expect(rules('d' + ':/data')).toEqual(['local absolute path']);
    expect(rules('open /Users/someone/file')).toEqual(['local absolute path']);
    expect(rules('cd /home/someone')).toEqual(['local absolute path']);
  });

  it('flags the local folder name outside the allowed files', () => {
    expect(rules(`see ${LOCAL_DIR}/notes`, { file: 'README.md' })).toContain('local folder name');
    expect(rules(`${LOCAL_DIR}/`, { file: '.gitignore' })).toEqual([]);
  });

  it('wording exemptions are limited to the rule module and its test', () => {
    expect(rules('planning', { file: 'src/core/hygiene.js' })).toEqual([]);
    expect(rules('planning', { file: 'src/core/git.js' })).toEqual(['internal wording']);
  });
});

describe('local terms', () => {
  const terms = parseLocalTerms('# comment\nSomeName\n\nprivate/folder # trailing\n');

  it('parses terms and ignores comments', () => {
    expect(terms.map((t) => t.term)).toEqual(['SomeName', 'private/folder']);
  });

  it('matches word terms as whole words, case-insensitively', () => {
    expect(rules('by somename', { localTerms: terms })).toEqual(['local term']);
    expect(rules('somenamefa', { localTerms: terms })).toEqual([]);
    expect(rules('in Private/Folder/x', { localTerms: terms })).toEqual(['local term']);
  });
});

describe('file set', () => {
  const files = {
    'README.md': 'Plain text.',
    'src/a.js': `// ${DASH}`,
    [`${LOCAL_DIR}/notes.md`]: 'x',
    'img.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0xe2, 0x80, 0x94]),
  };
  const read = (f) => (Buffer.isBuffer(files[f]) ? files[f] : Buffer.from(files[f]));

  it('reports tracked local files, dashes, and skips binaries', () => {
    const problems = checkFiles(Object.keys(files), read);
    expect(problems).toEqual([
      { file: 'src/a.js', rule: 'em-dash', match: DASH, line: 1, col: 4 },
      { file: `${LOCAL_DIR}/notes.md`, rule: 'local folder is tracked' },
    ]);
  });

  it('requires the local folder, data and node_modules to be ignored', () => {
    const problems = checkFiles([], read, { isIgnored: (p) => p.startsWith('data/') });
    expect(problems.map((p) => p.file)).toEqual([`${LOCAL_DIR}/probe`, 'node_modules/probe']);
  });

  it('isLocalPath sees Windows spellings', () => {
    expect(isLocalPath(`${LOCAL_DIR.toUpperCase()}\\x`)).toBe(true);
    expect(isLocalPath(`a/${LOCAL_DIR}. /b`)).toBe(true);
    expect(isLocalPath(`${LOCAL_DIR}x/b`)).toBe(false);
  });

  it('isBinary', () => {
    expect(isBinary(Buffer.from('text'))).toBe(false);
    expect(isBinary(Buffer.from([1, 0, 2]))).toBe(true);
  });
});
