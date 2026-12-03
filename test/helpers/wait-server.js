// Shared start-up wait for tests that spawn server.js: polls /api/sessions until it answers.
// Deadline default 60 s (a loaded box needs it), override with TEST_START_TIMEOUT_MS.
// On timeout the error carries the time waited and the server log.
// suggestion 15 (2026-12-03): a server that crashed at start (a fresh worktree without node_modules: "Cannot find package 'ws'")
// never answers, and the wait used to run the full 60 s for it. Node ends an uncaught crash with a "Node.js v<version>" line,
// so that line in the log fails the wait at once, with the log and, when node_modules is missing, the fix (npm ci).
// suggestion 17 (2026-12-03): a server that exits with no crash line (process.exit(1) on a taken port, a signal) was still
// waited 60 s; give the spawned process as { child } and its exit fails the wait at once, with the code and the log.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CRASHED = /^Node\.js v\d+\.\d+\.\d+\s*$/m;

export function startError(text, waited, { root = ROOT } = {}) {
  const hint = /ERR_MODULE_NOT_FOUND|Cannot find (package|module)/.test(text) && !fs.existsSync(path.join(root, 'node_modules'))
    ? `\nno node_modules in ${root}: run \`npm ci\` there (never symlink another checkout's node_modules)` : '';
  return new Error(`server crashed at start after ${waited} ms:${hint}\n${text}`);
}

const exitOf = (child) => (child && (child.exitCode !== null || child.signalCode !== null)
  ? (child.signalCode ? `signal ${child.signalCode}` : `code ${child.exitCode}`) : null);
// the exit can come before the last log bytes: wait for the pipes to close (at most 1 s) so the error carries them
const drained = (child) => new Promise((r) => {
  if (!child.stdout && !child.stderr) return r();
  const t = setTimeout(r, 1000); child.once('close', () => { clearTimeout(t); r(); });
  if (child.stdout?.readableEnded !== false && child.stderr?.readableEnded !== false) { clearTimeout(t); r(); }
});

export async function waitServer(url, log = () => '', { timeoutMs, child } = {}) {
  const limit = timeoutMs ?? (Number(process.env.TEST_START_TIMEOUT_MS) || 60000);
  const read = () => (typeof log === 'function' ? log() : log);
  const t0 = Date.now();
  for (;;) {
    // not kept: the caller's next request must not land on a connection the server is about to drop as idle
    try { if ((await fetch(`${url}/api/sessions`, { headers: { connection: 'close' } })).ok) return; } catch { /* not up yet */ }
    const exited = exitOf(child);
    if (exited) await drained(child);
    const waited = Date.now() - t0, text = read();
    if (CRASHED.test(String(text))) throw startError(String(text), waited);
    if (exited) throw new Error(`server exited (${exited}) before it answered, after ${waited} ms:\n${text}`);
    if (waited > limit) throw new Error(`server did not start after ${waited} ms (limit ${limit} ms):\n${text}`);
    await sleep(100);
  }
}
