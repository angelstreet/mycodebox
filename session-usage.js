// The usage line under the dock input (owner 2026-11-28): how full the context window is, what the whole conversation used (subagents
// included) and how much of it the prompt cache served. Read from the conversation's own files:
//   Claude  <projects>/<dir>/<id>.jsonl + <id>/**.jsonl (subagents); the window size is not in them, Claude Code gives it to the status
//           line, and scripts/claude-statusline-ratelimits.sh keeps it in <state>/context-window/<id>.json
//   Codex   the newest token_count record of the rollout file: totals and window size
// A conversation file only grows, so each is read once and then from where the last read stopped.
import { promises as fsp } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseClaudeLine } from './usage/ingest.js';
import { findSessionFile } from './conversation.js';

const CHUNK = 4 * 1024 * 1024;
const num = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
const sizeOf = (u) => u.input + u.output + u.cache_read + u.cache_write_5m + u.cache_write_1h;

// one message is several lines while its output grows: the largest wins
function keepLargest(msgs, r) {
  const old = msgs.get(r.id);
  if (!old || sizeOf(r.usage) > sizeOf(old.usage)) msgs.set(r.id, { usage: r.usage, subagent: r.subagent, ts: old?.ts ?? r.ts });
}

// calls fn(line) for each complete line after `from`; returns the offset after the last one
async function linesFrom(path, from, size, fn) {
  const h = await fsp.open(path, 'r');
  try {
    let pos = from, done = from, rest = Buffer.alloc(0);
    while (pos < size) {
      const buf = Buffer.alloc(Math.min(CHUNK, size - pos));
      const { bytesRead } = await h.read(buf, 0, buf.length, pos);
      if (!bytesRead) break;
      pos += bytesRead;
      const all = Buffer.concat([rest, buf.subarray(0, bytesRead)]);
      let a = 0;
      for (let b = all.indexOf(10, a); b !== -1; b = all.indexOf(10, a)) { fn(all.toString('utf8', a, b)); done += b + 1 - a; a = b + 1; }
      rest = all.subarray(a);
    }
    return done;
  } finally { await h.close(); }
}

async function jsonlUnder(dir, depth = 0) {
  let names; try { names = await fsp.readdir(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of names) {
    if (e.isDirectory() && depth < 3) out.push(...await jsonlUnder(join(dir, e.name), depth + 1));
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(join(dir, e.name));
  }
  return out;
}

// Pure: msgs = one Map per file, the main file first: id -> { usage, subagent, ts }. A message copied into a subagent's file counts once.
export function totalsOf(maps) {
  const sum = () => ({ tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  const total = sum(), sub = sum(), seen = new Set();
  let last = null;
  for (const m of maps) for (const [id, r] of m) {
    if (seen.has(id)) continue;
    seen.add(id);
    const u = r.usage;
    for (const t of r.subagent ? [total, sub] : [total]) {
      t.tokens += sizeOf(u); t.input += u.input; t.output += u.output; t.cacheRead += u.cache_read; t.cacheWrite += u.cache_write_5m + u.cache_write_1h;
    }
    if (!r.subagent && (!last || r.ts >= last.ts)) last = r;
  }
  const used = last ? last.usage.input + last.usage.cache_read + last.usage.cache_write_5m + last.usage.cache_write_1h : null;
  return { total, subagents: sub, used };
}

export const withShares = (agent, used, window, total, subagents) => {
  const asked = total.input + total.cacheRead + total.cacheWrite;
  return {
    agent,
    context: used == null ? null : { used, window: window || null, pct: window ? Math.min(100, Math.round((used / window) * 100)) : null },
    total, subagents,
    cachePct: asked ? Math.floor((total.cacheRead / asked) * 100) : null,   // floor: never "100%" while something was not cached
  };
};

// Pure: the newest token_count record in `text` (a rollout's tail) -> the same shape, or null
export function codexUsageOf(text) {
  const lines = String(text).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"token_count"')) continue;
    let info; try { info = JSON.parse(lines[i]).payload?.info; } catch { continue; }
    const t = info?.total_token_usage;
    if (!t) continue;
    const cached = num(t.cached_input_tokens), write = num(t.cache_write_input_tokens), output = num(t.output_tokens);
    const input = Math.max(0, num(t.input_tokens) - cached - write);   // codex input_tokens includes the cached part
    const total = { tokens: input + cached + write + output, input, output, cacheRead: cached, cacheWrite: write };
    return withShares('codex', num(info.last_token_usage?.total_tokens) || null, num(info.model_context_window), total, null);
  }
  return null;
}

// Pure: a conversation's records (a cloud session's, cloud-remote.js: it has no file here) -> the same id -> { usage, subagent, ts } Map
export function messagesOf(records) {
  const msgs = new Map();
  for (const o of records || []) {
    const r = o?.message?.usage ? parseClaudeLine(o, { subagent: !!o.isSidechain }) : null;
    if (r) keepLargest(msgs, r);
  }
  return msgs;
}

// Pure: the token chip's fields (what usage-view.js forSession gives a tmux session). No cost: pricing is the tailer's.
export function chipUsageOf(msgs, nowMs, windowDays = 14) {
  const day = new Date(nowMs).toISOString().slice(0, 10), since = nowMs - windowDays * 864e5;   // UTC days, as the tailer's
  const kept = new Map([...msgs].filter(([, r]) => r.ts >= since));
  if (!kept.size) return null;
  const today = totalsOf([new Map([...kept].filter(([, r]) => new Date(r.ts).toISOString().slice(0, 10) === day))]).total;
  return { todayCost: null, todayTokens: today.tokens, todayInput: today.input, todayOutput: today.output, todayCacheRead: today.cacheRead, todayCacheWrite: today.cacheWrite,
    todayFresh: true, totalCost: null, totalTokens: totalsOf([kept]).total.tokens, windowDays, outlier: false };
}

export function createSessionUsage({ stateDir, roots } = {}) {
  const files = new Map();     // path -> { off, msgs }
  const running = new Map();   // conversation id -> promise: two readers never move one offset

  async function readFile(path, subagent) {
    let st; try { st = await fsp.stat(path); } catch { return new Map(); }
    let f = files.get(path);
    if (!f || st.size < f.off) files.set(path, f = { off: 0, msgs: new Map() });
    if (st.size > f.off) f.off = await linesFrom(path, f.off, st.size, (line) => {
      if (!line.includes('"usage"')) return;
      let o, r; try { o = JSON.parse(line); r = parseClaudeLine(o, { subagent: subagent || !!o.isSidechain }); } catch { return; }
      if (!r) return;
      keepLargest(f.msgs, r);
    });
    return f.msgs;
  }

  async function readClaude(sid) {
    const main = await findSessionFile(sid, ...(roots ? [roots] : []));
    if (!main) return null;
    const maps = [await readFile(main, false)];
    for (const p of await jsonlUnder(join(dirname(main), sid))) maps.push(await readFile(p, true));
    const t = totalsOf(maps);
    let window = null;
    try { window = num(JSON.parse(await fsp.readFile(join(stateDir, 'context-window', `${sid}.json`), 'utf8')).window) || null; } catch { /* no status line yet */ }
    // a window smaller than what is in it is stale (the model changed): show the tokens alone
    return withShares('claude', t.used, window && t.used <= window ? window : null, t.total, t.subagents);
  }

  return {
    claude(sid) {
      if (!running.has(sid)) running.set(sid, readClaude(sid).finally(() => running.delete(sid)));
      return running.get(sid);
    },
    async codex(path) {
      let h; try { h = await fsp.open(path, 'r'); } catch { return null; }
      try {
        const { size } = await h.stat(), n = Math.min(size, CHUNK);
        const buf = Buffer.alloc(n);
        await h.read(buf, 0, n, size - n);
        return codexUsageOf(buf.toString('utf8'));
      } finally { await h.close(); }
    },
  };
}
