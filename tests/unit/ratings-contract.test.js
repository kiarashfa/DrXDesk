// Contract tests for the ratings file format owned by the ratings repo
// (shared/ratings.mjs and data/ratings.json). The desk reads and writes that file
// through this module, so these tests pin its behaviour. The real file is read only.

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DESK_ROOT, DEFAULTS } from '../../src/core/config.js';

const ratesRepo = path.resolve(DESK_ROOT, DEFAULTS.ratesRepo);
const modulePath = path.join(ratesRepo, 'shared', 'ratings.mjs');
const dataPath = path.join(ratesRepo, 'data', 'ratings.json');
const present = existsSync(modulePath);

const R = present ? await import(pathToFileURL(modulePath).href) : null;
const meta = present
  ? await import(pathToFileURL(path.join(ratesRepo, 'shared', 'rating-meta.mjs')).href)
  : null;

const row = (over = {}) => ({
  title: 'A Film',
  year: 2001,
  tmdbId: 10,
  scores: [4, 4, 4, 4, 2, 5, 5, 5, 5, 5],
  ...over,
});
const messages = (rows) => R.validateRatings(rows).map((p) => p.message);

describe.skipIf(!present)('ratings format (shared/ratings.mjs)', () => {
  describe('the real data/ratings.json', () => {
    const text = existsSync(dataPath) ? readFileSync(dataPath, 'utf8') : null;

    it.skipIf(!text)('is valid and round-trips byte for byte', () => {
      const rows = R.parseRatings(text);
      expect(R.validateRatings(rows)).toEqual([]);
      expect(R.serializeRatings(rows)).toBe(text);
    });

    it.skipIf(!text)('has one film per line, LF endings and a final newline', () => {
      const rows = R.parseRatings(text);
      const lines = text.split('\n');
      expect(text.includes('\r')).toBe(false);
      expect(lines.at(-1)).toBe('');
      expect(lines.length).toBe(rows.length + 3);
      expect(lines[0]).toBe('[');
      expect(lines.at(-2)).toBe(']');
    });

    it.skipIf(!text)('adding then removing a row leaves the file identical', () => {
      const rows = R.parseRatings(text);
      const added = R.serializeRatings([
        ...rows,
        row({ title: 'New Film', year: 2026, tmdbId: 999999999, ratedAt: '2026-11-30' }),
      ]);
      expect(added.split('\n').length).toBe(text.split('\n').length + 1);
      expect(added.startsWith(text.slice(0, -3))).toBe(true);
      const removed = R.serializeRatings(R.parseRatings(added).slice(0, -1));
      expect(removed).toBe(text);
    });
  });

  describe('serialize', () => {
    it('writes canonical key order and leaves out unset optional keys', () => {
      const shuffled = {
        scores: [1, 2, 3, 4, 5, 0, 1, 2, 3, 4],
        ratedAt: '2026-11-28',
        skip: false,
        hashtag: R.DEFAULT_HASHTAG,
        tmdbId: 123,
        year: 2026,
        title: 'New Film',
      };
      expect(R.serializeRatings([shuffled])).toBe(
        '[\n{"title":"New Film","year":2026,"tmdbId":123,"scores":[1,2,3,4,5,0,1,2,3,4],"ratedAt":"2026-11-28"}\n]\n',
      );
    });

    it('keeps skip, custom hashtags and id arrays', () => {
      const text = R.serializeRatings([
        row({ tmdbId: [258216, 249397], skip: true, hashtag: '#Other_' }),
      ]);
      expect(text).toBe(
        '[\n{"title":"A Film","year":2001,"tmdbId":[258216,249397],"skip":true,"hashtag":"#Other_","scores":[4,4,4,4,2,5,5,5,5,5]}\n]\n',
      );
    });

    it('writes an empty list', () => {
      expect(R.serializeRatings([])).toBe('[\n]\n');
      expect(R.parseRatings('[\n]\n')).toEqual([]);
    });

    it.each([
      '2:22',
      '3:10 to Yuma',
      'A | B',
      'He said "hi"',
      'Back\\slash',
      'Amélie',
      'Léon: The Professional',
      'Once Upon a Time… the Revolution',
      'Pages 3–4',
      '七人の侍',
    ])('round-trips the title %j', (title) => {
      const text = R.serializeRatings([row({ title })]);
      expect(text.split('\n')).toHaveLength(4);
      const back = R.parseRatings(text);
      expect(back[0].title).toBe(title);
      expect(R.serializeRatings(back)).toBe(text);
    });

    it('refuses to write invalid rows', () => {
      expect(() => R.serializeRatings([row({ scores: [1, 2, 3] })])).toThrow(R.RatingsError);
    });
  });

  describe('validate', () => {
    it.each([
      [{ scores: [4, 4, 4, 4, 2, 5, 5, 5, 5] }, /scores/],
      [{ scores: [4, 4, 4, 4, 2, 5, 5, 5, 5, 6] }, /scores/],
      [{ scores: [4, 4, 4, 4, 2.5, 5, 5, 5, 5, 5] }, /scores/],
      [{ scores: ['4', 4, 4, 4, 2, 5, 5, 5, 5, 5] }, /scores/],
      [{ year: 1879 }, /year/],
      [{ year: 2101 }, /year/],
      [{ year: '2001' }, /year/],
      [{ title: '' }, /title/],
      [{ title: ' Padded' }, /spaces/],
      [{ title: 'a\nb' }, /control/],
      [{ tmdbId: 0 }, /tmdbId/],
      [{ tmdbId: '10' }, /tmdbId/],
      [{ tmdbId: [10] }, /tmdbId array/],
      [{ tmdbId: [10, 10] }, /tmdbId array/],
      [{ skip: false }, /skip/],
      [{ hashtag: R?.DEFAULT_HASHTAG }, /omit it/],
      [{ hashtag: 'DrX_' }, /hashtag/],
      [{ ratedAt: '2026-02-30' }, /ratedAt/],
      [{ ratedAt: '28.11.2026' }, /ratedAt/],
      [{ socres: [] }, /unknown key "socres"/],
    ])('rejects %j', (over, re) => {
      const m = messages([row(over)]);
      expect(m.some((x) => re.test(x))).toBe(true);
    });

    it('accepts a row without tmdbId (matched by title)', () => {
      const r = row();
      delete r.tmdbId;
      expect(messages([r])).toEqual([]);
    });

    it('reports duplicate ids and duplicate title plus year with line numbers', () => {
      const problems = R.validateRatings([
        row({ tmdbId: [1, 2] }),
        row({ title: 'Other', tmdbId: 2 }),
        row({ title: 'a film', tmdbId: 3 }),
      ]);
      expect(problems).toEqual([
        { index: 1, line: 3, message: 'tmdbId 2 is already used on line 2' },
        { index: 2, line: 4, message: 'same title and year as line 2' },
      ]);
    });

    it('ignores skipped rows when looking for duplicates', () => {
      expect(messages([row(), row({ skip: true })])).toEqual([]);
    });

    it('parse rejects broken JSON and non-arrays, and accepts a byte order mark', () => {
      expect(() => R.parseRatings('[{')).toThrow(/not valid JSON/);
      expect(() => R.parseRatings('{}')).toThrow(/array/);
      expect(R.parseRatings(String.fromCharCode(0xfeff) + '[]')).toEqual([]);
    });
  });

  describe('helpers', () => {
    it('scoresToObject follows the criteria order and feeds computeTotals', () => {
      const scores = [4, 4, 4, 4, 2, 4, 4, 5, 5, 5];
      const obj = R.scoresToObject(scores);
      expect(Object.keys(obj)).toEqual(meta.ALL_KEYS.map((k) => k.key));
      expect(meta.computeTotals(obj)).toEqual({ contentAvg: 3.6, formAvg: 4.6, overall: 8.2 });
    });

    it('rowIds', () => {
      expect(R.rowIds(row())).toEqual([10]);
      expect(R.rowIds(row({ tmdbId: [1, 2] }))).toEqual([1, 2]);
      expect(R.rowIds({ title: 'x' })).toEqual([]);
    });
  });
});
