// Score helpers for the page. Criteria, totals and number formatting come from the
// ratings repo's shared modules (the same code the site uses).

import {
  ALL_KEYS,
  CONTENT_KEYS,
  FORM_KEYS,
  computeTotals,
  fmtScore,
  halfAverage,
} from '$rates/rating-meta.mjs';
import { scoresToObject } from '$rates/ratings.mjs';
import { movieSlug } from '$rates/slug.mjs';

export { ALL_KEYS, CONTENT_KEYS, FORM_KEYS, fmtScore, movieSlug };

/** Totals for ten scores (gaps allowed): formatted content, form and overall. */
export function totals(scores) {
  const obj = scoresToObject(scores.map((v) => (v === null ? undefined : v)));
  const full = computeTotals(obj);
  return {
    content: fmtScore(halfAverage(obj, CONTENT_KEYS)),
    form: fmtScore(halfAverage(obj, FORM_KEYS)),
    overall: full ? fmtScore(full.overall) : '–',
    value: full ? full.overall : null,
    complete: !!full,
  };
}

/** Title tag for the post: PascalCase of the title's letters and digits. */
export function titleTag(title) {
  return String(title ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join('');
}

/** The post text in the X format, with "_" for parts not scored yet. */
export function postKit({ tag, year, scores }) {
  const t = totals(scores);
  const cell = (s) => (s === null || s === undefined ? '_' : s);
  const avg = (v) => (v === '–' ? '_' : v);
  return [
    `#${tag || 'Title'} [${year ?? 'Year'}]`,
    `C: ${scores.slice(0, 5).map(cell).join(' | ')} ~ ${avg(t.content)}`,
    `F: ${scores.slice(5).map(cell).join(' | ')} ~ ${avg(t.form)}`,
    `R: ${t.complete ? t.overall : '_'}/10`,
    '',
    `#DrX_${tag || 'Title'}`,
  ].join('\n');
}

export const TMDB_IMG = 'https://image.tmdb.org/t/p/';
export const poster = (p, size = 'w185') => (p ? `${TMDB_IMG}${size}${p}` : null);
