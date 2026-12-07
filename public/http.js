// The fetch/JSON helpers of the dashboard. Each caller still decides what an error is; these only share the plumbing.

// a JSON request; `method` defaults to POST, anything else (signal, credentials) goes to fetch as it is
export const sendJson = (url, body, { method = 'POST', ...init } = {}) =>
  fetch(url, { ...init, method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
// the answer's JSON, or `fallback` when it has none
export const readJson = (r, fallback = {}) => r.json().catch(() => fallback);
// .then() steps: the JSON of an ok answer, else a rejection carrying the status number / else null
export const okJson = (r) => (r.ok ? r.json() : Promise.reject(r.status));
export const jsonOrNull = (r) => (r.ok ? r.json() : null);
// GET that throws Error("HTTP <status>") on a failed answer
export const getOkJson = async (url, init) => {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};
