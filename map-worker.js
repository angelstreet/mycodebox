// The worker that draws a map: it runs off the main thread, because a map reads every file of a repo and a
// big one is seconds of work. It answers with the map, or with the reason it could not draw it.
import { parentPort, workerData } from 'node:worker_threads';
import { buildBrain } from './brain.js';

try {
  const data = buildBrain({ root: workerData.root, skills: workerData.skills !== false });
  parentPort.postMessage({ ok: true, data });
} catch (e) {
  parentPort.postMessage({ ok: false, error: String((e && e.message) || e) });
}
