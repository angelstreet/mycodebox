// Tool round trips per session (session-minimax review, 2026-12-03, point 5).
//
// The agent works in round trips: it sends the whole conversation, the model asks for one tool, the result is added, the
// whole conversation is sent again. One tool call is one full-context round trip, so a turn that issues three calls in
// parallel costs one context read instead of three. Measured over the MiniMax transcripts of 7 days: 86% of the turns that
// carried tool calls issued exactly one (6025 of 7000), although the runtime runs several in a single message when asked.
// The AGENTS.md rule (2026-12-03) tells the sessions to batch; this is the measurement that shows whether they do.
//
// A "turn" here is one assistant message that carries tool calls. The finding is per session: the share of turns that used
// a single call. Pure core (roundTripsOf) plus a cached file scanner over the MiniMax session files, like loops.js over the
// Claude transcripts.
import { promises as fs, createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const ROUND_TRIP_DEFAULTS = { windowH: 48, minTurns: 20, singleShare: 0.6 };

// The turns of one session -> the finding, or null when the session is too small or batches well.
// turns: [{ at, calls }] (one entry per assistant message that carries tool calls).
export function roundTripsOf(turns, o = {}) {
  const c = { ...ROUND_TRIP_DEFAULTS, ...o };
  const list = turns || [];
  if (list.length < c.minTurns) return null;
  let calls = 0, single = 0, max = 0;
  for (const t of list) {
    const n = Number(t.calls) || 0;
    calls += n;
    if (n === 1) single++;
    if (n > max) max = n;
  }
  const share = calls ? single / list.length : 0;
  if (share < c.singleShare) return null;
  return {
    kind: 'single-call-turns',
    turns: list.length,
    calls,
    single,
    share: Math.round(share * 1000) / 1000,
    maxCalls: max,
    savedCalls: calls - list.length,   // the calls that a batched turn would have saved
    detail: `${single} of ${list.length} turns issued one call (${Math.round(share * 100)}%), ${calls} calls in all: batching them in one turn would save ${calls - list.length} full-context round trips`,
  };
}

// The tool calls of one assistant message record -> its count.
export function callsOfRecord(rec) {
  const m = rec?.message || rec;
  if (!m || m.role !== 'assistant' || !Array.isArray(m.content)) return 0;
  let n = 0;
  for (const b of m.content) if (b && b.type === 'toolCall') n++;
  return n;
}

// The session files of the MiniMax runtime: <root>/YYYY/MM/DD/<time>-session_<id>/messages.jsonl.
async function sessionDirs(root, since) {
  const out = [];
  const walk = async (dir, depth) => {
    if (depth > 5) return;
    const f = join(dir, 'messages.jsonl');
    let fst; try { fst = await fs.stat(f); } catch { fst = null; }
    if (fst && fst.mtimeMs >= since) out.push({ dir, file: f, mtime: fst.mtimeMs, size: fst.size });
    let names; try { names = await fs.readdir(dir); } catch { return; }
    for (const n of names) {
      const p = join(dir, n);
      let st; try { st = await fs.stat(p); } catch { continue; }
      if (st.isDirectory()) await walk(p, depth + 1);
    }
  };
  await walk(root, 0);
  return out;
}

// The mvs_ session id of a session directory (the directory name carries it base64; manifest.json has it in the clear).
async function sessionIdOf(dir) {
  try {
    const j = JSON.parse(await fs.readFile(join(dir, 'manifest.json'), 'utf8'));
    if (j?.sessionId) return String(j.sessionId);
  } catch { /* no manifest */ }
  const name = dir.split('/').pop() || '';
  const m = /session_(.+)$/.exec(name);
  if (!m) return null;
  try { return Buffer.from(m[1], 'base64').toString('utf8'); } catch { return null; }
}

// -> [{ session, kind, turns, calls, single, share, detail }] for the sessions that issue one call per turn.
// The scan re-reads only the files that grew.
export function createRoundTripScanner({ root = join(homedir(), '.minimax', 'v2', 'sessions'), now = () => Date.now(), opts = {} } = {}) {
  const cache = new Map();
  return async function scan() {
    const c = { ...ROUND_TRIP_DEFAULTS, ...opts };
    const since = now() - c.windowH * 3600e3;
    const out = [];
    for (const s of await sessionDirs(root, since)) {
      let turns;
      const hit = cache.get(s.file);
      if (hit && hit.size === s.size && hit.mtime === s.mtime) turns = hit.turns;
      else {
        turns = [];
        const rl = createInterface({ input: createReadStream(s.file, { encoding: 'utf8' }), crlfDelay: Infinity });
        for await (const line of rl) {
          if (!line) continue;
          let rec; try { rec = JSON.parse(line); } catch { continue; }
          const n = callsOfRecord(rec);
          if (!n) continue;
          turns.push({ at: rec?.timestamp || rec?.message?.timestamp || 0, calls: n });
        }
        cache.set(s.file, { size: s.size, mtime: s.mtime, turns });
      }
      const recent = turns.filter((t) => !t.at || t.at >= since);
      const f = roundTripsOf(recent, c);
      if (!f) continue;
      const id = await sessionIdOf(s.dir);
      if (!id) continue;
      out.push({ session: id, ...f });
    }
    return out.sort((a, b) => b.savedCalls - a.savedCalls);
  };
}
