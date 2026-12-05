// The map of a project. A workspace is a repo, and every repo has its own tree, so the map is built per
// project: the dashboard asks for the project it is looking at and gets that project's picture.
//
// Building reads every file of the repo (a big one is seconds of work), so it runs in a worker thread: the
// dashboard never waits for a map to be drawn. The answer is the map that is ready; a fresh one is built in
// the background, and the page asks again until the new one is there.
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const MAP_TTL_MS = 60_000;
const WORKER = join(dirname(fileURLToPath(import.meta.url)), 'map-worker.js');

// The builder that runs in the worker thread: one map per project, off the main thread.
export function workerBuild({ root, skills = true, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    let worker;
    try { worker = new Worker(WORKER, { workerData: { root, skills } }); } catch (e) { reject(e); return; }
    const timer = setTimeout(() => { try { worker.terminate(); } catch { /* gone */ } reject(new Error('the map build timed out')); }, timeoutMs);
    worker.on('message', (m) => { clearTimeout(timer); try { worker.terminate(); } catch { /* gone */ } if (m && m.ok) resolve(m.data); else reject(new Error((m && m.error) || 'the map build failed')); });
    worker.on('error', (e) => { clearTimeout(timer); reject(e); });
    worker.on('exit', (code) => { clearTimeout(timer); if (code) reject(new Error(`the map build stopped (${code})`)); });
  });
}

// The cache: one entry per project. A stale map is still served (it is a map), and a fresh one is built
// in the background while it is.
export function createProjectMaps({ build = workerBuild, now = () => Date.now(), ttlMs = MAP_TTL_MS, retryMs = 30_000, onError = () => {} } = {}) {
  const cache = new Map();
  const entryFor = (project) => {
    if (!cache.has(project)) cache.set(project, { at: 0, data: null, building: false, error: null, failedAt: 0, promise: null });
    return cache.get(project);
  };
  const start = (project, root, skills) => {
    const e = entryFor(project);
    if (e.building) return e.promise;
    if (e.error && now() - e.failedAt < retryMs) return Promise.resolve(null);   // a build that failed is not retried at once
    e.building = true;
    e.error = null;
    e.promise = Promise.resolve(build({ root, skills })).then((data) => {
      e.data = data; e.at = now(); e.building = false; e.promise = null;
      return data;
    }).catch((err) => {
      e.building = false;
      e.promise = null;
      e.failedAt = now();
      e.error = String((err && err.message) || err);
      onError(project, e.error);
      return null;
    });
    return e.promise;
  };
  return {
    // The map of a project: the one that is ready, and whether a newer one is on the way.
    get(project, root, { skills = true } = {}) {
      const e = entryFor(project);
      const fresh = e.data && now() - e.at < ttlMs;
      if (!fresh) start(project, root, skills);
      return { data: e.data, building: e.building && !e.data, refreshing: e.building && !!e.data, at: e.at, error: e.error, project };
    },
    // Draw a map before anyone asks for it: the build starts now, in the worker thread, and the answer is
    // there when the first request comes. The server calls this when it starts, so a restart does not
    // leave the owner waiting for a tree to be read. Nothing is written down: the map is still read out
    // of the tree, it is just read earlier.
    warm(project, root, { skills = true } = {}) {
      const e = entryFor(project);
      if (e.building) return e.promise;                    // a build is already on the way
      if (e.data && now() - e.at < ttlMs) return Promise.resolve(e.data);   // it is fresh already
      return start(project, root, skills);
    },
    // Put a map that was built elsewhere (the server's own, built in place) into the cache.
    set(project, data) { const e = entryFor(project); e.data = data; e.at = now(); e.building = false; e.error = null; },
    has(project) { return cache.has(project); },
    stats() { return [...cache.entries()].map(([project, e]) => ({ project, at: e.at, building: e.building, has: !!e.data, error: e.error })); },
  };
}
