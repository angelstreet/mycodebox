// A JSON file read on every poll, parsed again only when it changed (2026-11-30: the dashboard read manager.json ~300 times a second
// and parsed the 300 KB goals.json ~5 times a second, measured with bpftrace). The key is inode + size + mtime + ctime: an edit in place,
// an atomic rename and a truncation all change it, so a settings change still takes effect at the next call without a restart.
// A file changed less than RACY_MS before it was read is read again at the next call: the file times tick coarsely (a few ms), so a
// same-size rewrite in the same tick would otherwise keep the old value.
// read() returns a fresh copy (callers may change what they get) and throws what readFileSync / JSON.parse would have thrown.
import { readFileSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';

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

// The text of a file read on every call, read from disk again only when it changed (2026-11-30: tasks.jsonl, tester/runs.jsonl and
// the owner-question ledger were read whole about 25 times in 3 minutes each). Same key and racy window as above. Each caller still
// parses it, so nothing parsed is shared. Throws what readFileSync would; a failed read is never kept. -> () => string
export function createTextCache(file) {
  let key = null, text = '';
  return function read() {
    let st;
    try { st = statSync(file); } catch (e) { key = null; throw e; }
    const k = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
    if (k === key) return text;
    key = null;
    const next = readFileSync(file, 'utf8');
    text = next;
    if (Date.now() - Math.max(st.mtimeMs, st.ctimeMs) >= RACY_MS) key = k;
    return text;
  };
}

// A JSONL file that only grows, parsed once per line (2026-11-30: the decision journal read the whole 11 MB merge-decisions.jsonl
// every 20 s). Each call reads only the bytes appended since the last one; a new inode, a shorter file or changed first bytes (a
// rewrite or rotation) read it again from the start. The text after the last newline is parsed on each call and never kept, as a
// whole-file read would see it. Lines that do not parse are skipped. -> { read() => Promise<object[]> } (the parsed rows are shared:
// callers must not change them; the array is a fresh copy)
export function createJsonlAppendReader(file) {
  let ino = null, offset = 0, head = '', rows = [];
  const HEAD = 64;
  const parse = (s, into) => { for (const l of s.split('\n')) { if (!l) continue; try { into.push(JSON.parse(l)); } catch { /* skipped, as readJsonl does */ } } };
  let chain = Promise.resolve();
  async function step() {
    let fh;
    try { fh = await open(file, 'r'); } catch { ino = null; offset = 0; head = ''; rows = []; return []; }
    try {
      const st = await fh.stat();
      const bytes = async (pos, len) => { const b = Buffer.alloc(len); const { bytesRead } = await fh.read(b, 0, len, pos); return b.subarray(0, bytesRead); };
      if (st.ino !== ino || st.size < offset || (offset > 0 && (await bytes(0, head.length)).toString('latin1') !== head)) { ino = st.ino; offset = 0; rows = []; }
      let frag = '';
      if (st.size > offset) {
        const got = await bytes(offset, st.size - offset);
        const last = got.lastIndexOf(0x0a);
        if (last >= 0) { parse(got.toString('utf8', 0, last), rows); offset += last + 1; }
        frag = got.toString('utf8', last + 1);
      }
      head = offset > 0 ? (await bytes(0, Math.min(HEAD, offset))).toString('latin1') : '';
      const out = rows.slice();
      if (frag) parse(frag, out);
      return out;
    } finally { await fh.close(); }
  }
  return { read() { const p = chain.then(step); chain = p.catch(() => {}); return p; } };
}
