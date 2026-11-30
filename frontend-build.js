// The frontend's build id: a fingerprint of the files the dashboard serves (name, size, mtime under public/, vendor/ left out).
// Sent as `build` on every /ws/status status message (on connect and each poll), so an open tab reloads onto a deploy
// (public/build-reload.js). Before it, a tab reloaded only when sw.js itself changed: on 2026-11-30 the owner's open tab still ran
// the code from before the "owner step reads needs you" fix and drew a manager-started needs-owner stop teal.
import { readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const SERVED = /\.(?:js|css|html|webmanifest|svg)$/;

// Pure enough to test: dir -> 12-hex id, '' when the folder cannot be read.
export function frontendBuildOf(dir) {
  try {
    const h = createHash('sha1');
    for (const f of readdirSync(dir).filter((n) => SERVED.test(n)).sort()) {
      const st = statSync(join(dir, f));
      if (st.isFile()) h.update(`${f}\0${st.size}\0${Math.trunc(st.mtimeMs)}\n`);
    }
    return h.digest('hex').slice(0, 12);
  } catch { return ''; }
}

// get() reads the folder again at most every ttlMs (the status tick calls it every poll).
export function createFrontendBuild({ dir, ttlMs = 10000, now = Date.now }) {
  let at = -Infinity, id = '';
  return { get() { if (now() - at >= ttlMs) { id = frontendBuildOf(dir); at = now(); } return id; } };
}
