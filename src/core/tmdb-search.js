// TMDB title search for the Find step. Each search is typed by the user, so these
// requests are deliberate; answers are kept in memory for a few minutes and never
// written to disk. The key stays in this process and is never logged or returned.

const BASE = 'https://api.themoviedb.org/3/search/movie';
const TTL_MS = 10 * 60_000;
const MAX_ENTRIES = 200;

export class SearchError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * @param {object} opts
 * @param {{ get: (n: string) => string|undefined }} opts.keys
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {() => number} [opts.now]
 */
export function createSearch({ keys, fetchImpl = fetch, now = Date.now }) {
  const cache = new Map();

  return async function search({ query, year, page = 1 }) {
    const q = String(query ?? '').trim();
    if (q.length < 1 || q.length > 120)
      throw new SearchError(400, 'Type a title (1 to 120 characters)');
    if (year != null && year !== '' && !/^(18[89]\d|19\d\d|20\d\d|2100)$/.test(String(year))) {
      throw new SearchError(400, 'Year must be four digits');
    }
    if (!Number.isInteger(page) || page < 1 || page > 50) throw new SearchError(400, 'Bad page');
    const key = `${q.toLowerCase()}|${year ?? ''}|${page}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < TTL_MS) return hit.value;

    const params = new URLSearchParams({ query: q, include_adult: 'false', page: String(page) });
    if (year) params.set('year', String(year));
    const headers = { Accept: 'application/json' };
    const token = keys.get('TMDB_TOKEN');
    if (token) headers.Authorization = `Bearer ${token}`;
    else if (keys.get('TMDB_API_KEY')) params.set('api_key', keys.get('TMDB_API_KEY'));
    else throw new SearchError(503, 'No TMDB key in DrXRates/.env');

    let res;
    try {
      res = await fetchImpl(`${BASE}?${params}`, { headers, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new SearchError(502, 'TMDB did not answer; check the connection');
    }
    if (res.status === 401) throw new SearchError(502, 'TMDB refused the key');
    if (res.status === 429)
      throw new SearchError(503, 'TMDB asks to slow down; try again in a moment');
    if (!res.ok) throw new SearchError(502, `TMDB answered ${res.status}`);
    const data = await res.json();
    const value = {
      page: data.page ?? page,
      totalPages: Math.min(data.total_pages ?? 1, 50),
      totalResults: data.total_results ?? 0,
      results: (data.results ?? []).map((m) => ({
        id: m.id,
        title: m.title,
        originalTitle: m.original_title && m.original_title !== m.title ? m.original_title : null,
        year: m.release_date ? Number(m.release_date.slice(0, 4)) : null,
        poster: m.poster_path ?? null,
        votes: m.vote_count ?? 0,
      })),
    };
    cache.set(key, { at: now(), value });
    if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
    return value;
  };
}
