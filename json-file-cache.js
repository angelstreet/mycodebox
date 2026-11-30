// A JSON file read on every poll, parsed again only when it changed (2026-11-30: the dashboard read manager.json ~300 times a second
// and parsed the 300 KB goals.json ~5 times a second, measured with bpftrace). The key is inode + size + mtime + ctime: an edit in place,
// an atomic rename and a truncation all change it, so a settings change still takes effect at the next call without a restart.
// A file changed less than RACY_MS before it was read is read again at the next call: the file times tick coarsely (a few ms), so a
// same-size rewrite in the same tick would otherwise keep the old value.
// read() returns a fresh copy (callers may change what they get) and throws what readFileSync / JSON.parse would have thrown.
import { readFileSync, statSync } from 'node:fs';

const RACY_MS = 1000;

export function createJsonFileCache(file, { clone = true, parse = JSON.parse } = {}) {
  let key = null, value, error = null;
  function load() {
    let st;
    try { st = statSync(file); } catch (e) { key = null; throw e; }
    const k = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
    if (k !== key) {
      try { value = parse(readFileSync(file, 'utf8')); error = null; } catch (e) { error = e; }
      key = Date.now() - Math.max(st.mtimeMs, st.ctimeMs) < RACY_MS ? null : k;
    }
    if (error) throw error;
    return value;
  }
  return {
    read: () => { const v = load(); return clone && v && typeof v === 'object' ? structuredClone(v) : v; },
    // the cached object itself: for read-only callers on a hot path (do not change it)
    peek: load,
  };
}
