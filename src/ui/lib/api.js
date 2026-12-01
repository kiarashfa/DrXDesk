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
export const getJobs = () => call('GET', '/api/jobs');
export const startAction = (name, args = {}) => call('POST', `/api/actions/${name}`, { args });
export const cancelJob = (id) => call('POST', `/api/jobs/${id}/cancel`, {});
