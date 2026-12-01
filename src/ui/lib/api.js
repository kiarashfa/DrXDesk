// Calls to the local server. Same origin only; the auth cookie travels automatically.
//
// The online demo is a build in mode "demo": there every call is answered in the browser
// by the stand-in in ../demo/server.js, loaded on first use. Other builds leave it out.

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const DEMO = import.meta.env.MODE === 'demo';
let demo = null;
const demoServer = async () => (demo ??= await import('../demo/server.js'));

async function call(method, url, body) {
  if (DEMO) return (await demoServer()).call(method, url, body);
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
export const getFramesList = () => call('GET', '/api/frames');
export const getRelease = () => call('GET', '/api/release');
export const startRelease = (frames, fullBuild) =>
  call('POST', '/api/release/start', { frames, fullBuild });
export const setReleaseMessages = (m) => call('POST', '/api/release/messages', m);
export const setReleaseOptions = (o) => call('POST', '/api/release/options', o);
export const overrideLive = (typed) => call('POST', '/api/release/override', { typed });
export const acceptChurn = () => call('POST', '/api/release/accept-churn', {});
export const abandonRelease = () => call('POST', '/api/release/abandon', {});
export const checkService = (service) => call('POST', '/api/health/check', { service });
export const getSheet = (id) => call('GET', `/api/frames/${id}`);
export const saveGroups = (id, g) => call('POST', `/api/frames/${id}/groups`, g);
export const removeUpload = (id, file) => call('POST', `/api/frames/${id}/remove`, { file });
export const stopEncode = () => call('POST', '/api/frames/stop', {});
export const previewUrl = (id, file, large = false) =>
  DEMO
    ? (demo?.previewUrl(id, file) ?? '')
    : `/api/frames/${id}/preview/${file}${large ? '?size=large' : ''}`;
export const publishedUrl = (id, frame, large = false) =>
  DEMO
    ? (demo?.publishedUrl(id, frame, large) ?? '')
    : `/api/frames/${id}/published/${String(frame).padStart(3, '0')}${large ? '' : '-640'}.avif`;
/** Demo only: forget everything the visitor did. */
export const resetDemo = async () => DEMO && (await demoServer()).resetDemo();

/** Upload one image file for a film. Resolves with the stored entry ({ file, duplicate }). */
export async function uploadFile(id, file) {
  if (DEMO) return (await demoServer()).upload(id, file);
  const res = await fetch(`/api/uploads/${id}`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      'X-File-Name': encodeURIComponent(file.name),
      'Content-Type': 'application/octet-stream',
    },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? res.statusText);
  return data;
}

/**
 * Start an action and wait for it to finish, passing log lines as they arrive.
 * Resolves with the finished job ({ state, result, error }). onState gets each state
 * update (with progress, for jobs that report it).
 */
export async function runAction(name, args = {}, onLog = () => {}, onState = () => {}) {
  if (DEMO) return (await demoServer()).runAction(name, args, onLog, onState);
  const { job } = await startAction(name, args);
  return new Promise((resolve, reject) => {
    const es = new EventSource(`/api/jobs/${job.id}/events`);
    let last = job;
    es.addEventListener('log', (e) => onLog(JSON.parse(e.data)));
    es.addEventListener('state', (e) => {
      last = JSON.parse(e.data);
      onState(last);
    });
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
