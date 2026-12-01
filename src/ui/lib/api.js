// Calls to the local server. Same origin only; the auth cookie travels automatically.

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function call(method, url, body) {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? res.statusText);
  return data;
}

export const getHealth = () => call('GET', '/api/health');
export const getOverview = () => call('GET', '/api/overview');
export const getRatings = () => call('GET', '/api/ratings');
export const getBackups = () => call('GET', '/api/backups');
export const searchFilms = (q, year, page = 1) => {
  const p = new URLSearchParams({ q, page: String(page) });
  if (year) p.set('year', year);
  return call('GET', `/api/search?${p}`);
};
export const getFilm = (id) => call('GET', `/api/films/${id}`);
export const getDrafts = () => call('GET', '/api/drafts');
export const createDraft = (d) => call('POST', '/api/drafts', d);
export const updateDraft = (id, d) => call('POST', `/api/drafts/${id}`, d);
export const deleteDraft = (id) => call('POST', `/api/drafts/${id}/delete`, {});
export const previewDrafts = (ids) => call('POST', '/api/drafts/preview', { ids });
export const startAction = (name, args = {}) => call('POST', `/api/actions/${name}`, { args });
export const getJob = (id) => call('GET', `/api/jobs/${id}`);
export const cancelJob = (id) => call('POST', `/api/jobs/${id}/cancel`, {});

/**
 * Start an action and wait for it to finish, passing log lines as they arrive.
 * Resolves with the finished job ({ state, result, error }).
 */
export async function runAction(name, args = {}, onLog = () => {}) {
  const { job } = await startAction(name, args);
  return new Promise((resolve, reject) => {
    const es = new EventSource(`/api/jobs/${job.id}/events`);
    let last = job;
    es.addEventListener('log', (e) => onLog(JSON.parse(e.data)));
    es.addEventListener('state', (e) => (last = JSON.parse(e.data)));
    es.addEventListener('end', () => {
      es.close();
      getJob(job.id).then(
        (d) => resolve(d.job),
        () => resolve(last),
      );
    });
    es.onerror = () => {
      es.close();
      getJob(job.id).then(
        (d) =>
          d.job.state === 'running'
            ? reject(new Error('Lost the connection to the job'))
            : resolve(d.job),
        reject,
      );
    };
  });
}
