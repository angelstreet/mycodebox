// Usage attribution shared by the integration lane, scripts/manager-run.js and scripts/v2-ledger.js (docs/v2/SCORING.md
// "Round 14b"): sums usage-ledger.jsonl rows inside a time window into model, runtime, tokens and cost. No price table
// here: cost is the row's own (usage/ingest.js priced it); an unpriced row stays unknown. A flat-plan model (registry
// billing "subscription", e.g. MiniMax) has no per-token cost: its cost is null with plan 'flat', never 0.
import { openSync, readSync, fstatSync, closeSync } from 'node:fs';
import { readFileSync as readFile } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const LEDGER_TAIL_BYTES = 16 * 1024 * 1024;   // a window is at most a day: the tail of the append-only ledger covers it

let flat = null;
// Runtimes/models whose registry billing is "subscription". The ledger's agent name equals the registry runtime.
export function flatPlan(agent, model) {
  if (!flat) {
    flat = { runtimes: new Set(), models: new Set() };
    // The registry file is read as data: server.js must load no V2 module statically (T16). Billing defaults by runtime as in model-registry.js.
    try {
      for (const e of JSON.parse(readFile(fileURLToPath(new URL('./orchestration/models.json', import.meta.url)), 'utf8')).models) {
        if ((e.billing ?? (e.runtime === 'minimax' ? 'subscription' : null)) === 'subscription') { flat.runtimes.add(e.runtime); flat.models.add(e.model); }
      }
    } catch { /* no registry: nothing is flat */ }
  }
  return flat.models.has(model) || flat.runtimes.has(agent);
}

// Parsed rows of the ledger's last `bytes`, or [] when the file is missing. Sync: callers are rare, one-shot events.
export function readLedgerTail(file, bytes = LEDGER_TAIL_BYTES) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size, len = Math.min(size, bytes), buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    let text = buf.toString('utf8');
    if (size > len) text = text.slice(text.indexOf('\n') + 1);
    const out = [];
    for (const l of text.split('\n')) { if (!l) continue; try { out.push(JSON.parse(l)); } catch { /* torn */ } }
    return out;
  } catch { return []; } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* */ } }
}

// The same rows as readLedgerTail(file, bytes), reading only what was appended since the last call (2026-11-30: the minimax meter
// re-read a 16 MiB tail every 20 s, the turn meter 2 MiB every 10 s). Kept: the complete lines that start after size - bytes, plus a
// last line without its newline when it parses (as the tail read does). A new inode, a shorter file, or changed first bytes or bytes
// before the read offset (rewritten in place) start over. Sync, like readLedgerTail. -> read(file) => rows
export function createLedgerTailReader(bytes = LEDGER_TAIL_BYTES) {
  const files = new Map();   // file -> { ino, offset, head, mark, lines: [{ start, row }] }
  const MARK = 128;
  const at = (fd, pos, len) => { const b = Buffer.alloc(len); const n = readSync(fd, b, 0, len, pos); return b.toString('latin1', 0, n); };
  return function read(file) {
    let fd;
    try {
      fd = openSync(file, 'r');
      const st = fstatSync(fd), size = st.size;
      let f = files.get(file);
      if (f && (f.ino !== st.ino || size < f.offset || (f.offset > 0 && (at(fd, 0, f.head.length) !== f.head || at(fd, f.offset - f.mark.length, f.mark.length) !== f.mark)))) f = null;
      if (!f) {   // first read: only the window, as the tail read does
        const from = Math.max(0, size - bytes);
        f = { ino: st.ino, offset: from, head: '', mark: '', lines: [], skipFirst: from > 0 };
        files.set(file, f);
      }
      let tail = '';
      if (size > f.offset) {
        const buf = Buffer.alloc(size - f.offset), got = buf.subarray(0, readSync(fd, buf, 0, buf.length, f.offset));
        let a = 0;
        if (f.skipFirst) { const nl = got.indexOf(10); if (nl < 0) { a = got.length; } else { a = nl + 1; f.skipFirst = false; } }
        const last = got.lastIndexOf(10);
        for (let b = a <= last ? got.indexOf(10, a) : -1; b !== -1 && b <= last; b = got.indexOf(10, a)) {
          if (b > a) { let row; try { row = JSON.parse(got.toString('utf8', a, b)); } catch { /* torn */ } if (row !== undefined) f.lines.push({ start: f.offset + a, row }); }
          a = b + 1;
        }
        if (last >= 0 && !f.skipFirst) { tail = got.toString('utf8', last + 1); f.offset += last + 1; }
        else if (!f.skipFirst) tail = got.toString('utf8', a);
        if (f.offset > 0 && last >= 0) { f.head = at(fd, 0, Math.min(MARK, f.offset)); f.mark = at(fd, Math.max(0, f.offset - MARK), Math.min(MARK, f.offset)); }
      }
      const cut = size - bytes;   // keep lines starting after it
      if (cut > 0) { let i = 0; while (i < f.lines.length && f.lines[i].start <= cut) i++; if (i) f.lines.splice(0, i); }
      const out = f.lines.map((l) => l.row);
      if (tail) { try { out.push(JSON.parse(tail)); } catch { /* torn */ } }
      return out;
    } catch { files.delete(file); return []; } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* */ } }
  };
}

// Dominant model/agent (by cost, then tokens) plus summed tokens and cost of the rows inside (from, to]; null with no rows.
// -> { agent, model, tokens (in+out+cache), tokensIn, tokensOut, costUsd (null = unknown or flat plan), plan: 'flat'|null, rows }
export function attribute(rows, from, to) {
  const m = new Map(); let cost = 0, priced = false, unpriced = false, tokIn = 0, tokOut = 0, tokCache = 0, n = 0;
  for (const r of rows || []) {
    if (!Number.isFinite(r.ts) || r.ts <= from || r.ts > to) continue;
    n++;
    const u = r.usage || {}, cache = (u.cache_read || 0) + (u.cache_write_5m || 0) + (u.cache_write_1h || 0);
    tokIn += u.input || 0; tokOut += u.output || 0; tokCache += cache;
    const isFlat = flatPlan(r.agent, r.model);
    const c = !isFlat && r.cost && Number.isFinite(r.cost.total) ? r.cost.total : 0;
    if (c > 0) { cost += c; priced = true; }
    if (!isFlat && !(r.cost && Number.isFinite(r.cost.total))) unpriced = true;   // an unpriced row is unknown, not 0
    const key = `${r.agent || 'unknown'}\t${r.model || 'unknown'}`;
    const e = m.get(key) || { w: 0 }; e.w += c * 1e6 + (u.input || 0) + (u.output || 0) + cache; m.set(key, e);
  }
  if (!n) return null;
  const [agent, model] = [...m.entries()].sort((a, b) => b[1].w - a[1].w)[0][0].split('\t');
  const isFlat = flatPlan(agent, model);
  return { agent, model, tokens: tokIn + tokOut + tokCache, tokensIn: tokIn, tokensOut: tokOut, costUsd: priced && !unpriced ? cost : null, plan: isFlat && !priced ? 'flat' : null, rows: n };
}

// True when `row`'s working directory sits inside `wt`. Subagent rows carry workCwd (the directory the
// subagent tool actually ran in); `cwd` is the parent session's folder and is only used when workCwd is absent.
export function rowCwdMatchesWorktree(row, wt) {
  if (!row || !wt) return false;
  const c = row.workCwd || row.cwd;
  return !!(c && (c === wt || c.startsWith(`${wt}/`)));
}
