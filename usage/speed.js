// Token speed: how fast a model WRITES, per provider and per model (owner 2026-12-03: "drop it i want speed").
//
// Speed = output tokens / generation time of ONE API call. The generation time is the call's own clock: from the
// request leaving to the response's end, so it includes the time to the first token but no tool run, no idle wait
// and no other call (each record's gen_ms, set by usage/ingest.js from what the tool logs):
//   Claude Code  the `api-request` line's timestamp (else the previous user / tool-result line) -> the reply's line
//   Codex        the previous tool output / user message -> the token_usage_record line
//   OpenCode     the message's time.created -> time.completed
//   MiniMax      the assistant message's start -> the start of the next tool (its timer, or a quick tool's result)
// Input and cache tokens are NOT counted: they are the context the model re-reads on every call (about 98 % of all
// tokens), not text it writes. The first version (tokens of every kind over 5-minute slots of activity) measured
// context size x turn rate and showed 24k tok/s; it is gone.
//
// A call with fewer than MIN_OUTPUT tokens is left out: its time is mostly the time to the first token, so it says
// nothing about speed. A call with no gen_ms (the tool did not log a start) or an implausible one is left out too.
//
// Per group (a provider, a model, everything):
//   avg     the pooled speed: the group's output tokens over its generation time (a long call weighs more)
//   median  the middle call
//   slow    the 10th percentile call; fast: the 90th (min / max of single calls are noise: one stalled stream)
//   calls, sessions, tokens (output tokens of the measured calls), genMs
// perDay: the same per UTC day (calls, tokens, genMs, avg), per provider and per model, for a speed-over-time chart.
//
// buildSpeed is pure. The caller stores the result (usage-summary.json) and logs it (usage-speed.jsonl).
import { promises as fsp } from 'node:fs';
import { dirname } from 'node:path';

export const SPEED_UNIT = 'tok/s';
export const MIN_OUTPUT = 50;              // output tokens below this: the call is all time-to-first-token
export const MAX_GEN_MS = 15 * 60000;      // a longer "call" is a lost start mark, not a call
const DAY_MS = 86400000;
const dayOf = (ts) => new Date(ts).toISOString().slice(0, 10);
const round = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v));

// One measured call of a record, or null. -> { agent, model, session, day, out, ms, speed }
export function callOf(r) {
  if (!r || !Number.isFinite(r.ts)) return null;
  const out = r.usage?.output || 0, ms = r.gen_ms;
  if (!(out >= MIN_OUTPUT) || !Number.isFinite(ms) || ms <= 0 || ms > MAX_GEN_MS) return null;
  return { agent: r.agent || 'unknown', model: r.model || 'unknown', session: r.trace || r.label || r.session || 'unknown', day: dayOf(r.ts), out, ms, speed: out / (ms / 1000) };
}

// The q-quantile of sorted numbers (linear between the two nearest).
function quantile(sorted, q) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

function statsOf(calls, withAgent) {
  const speeds = calls.map((c) => c.speed).sort((a, b) => a - b);
  const tokens = calls.reduce((s, c) => s + c.out, 0), genMs = calls.reduce((s, c) => s + c.ms, 0);
  return {
    calls: calls.length,
    sessions: new Set(calls.map((c) => c.session)).size,
    tokens, genMs,
    avg: round(tokens / (genMs / 1000)),
    median: round(quantile(speeds, 0.5)),
    slow: round(quantile(speeds, 0.1)),
    fast: round(quantile(speeds, 0.9)),
    ...(withAgent ? agentsOf(calls) : {}),
  };
}
// A model can run under several agents (a Claude Code session may run MiniMax-M3): `agents` = every one, busiest first;
// `agent` = the busiest.
function agentsOf(calls) {
  const n = new Map();
  for (const c of calls) n.set(c.agent, (n.get(c.agent) || 0) + 1);
  const agents = [...n].sort((a, b) => b[1] - a[1]).map(([a]) => a);
  return { agent: agents[0], agents };
}

function groupBy(calls, keyOf, withAgent = false) {
  const m = new Map();
  for (const c of calls) { const k = keyOf(c); if (!m.has(k)) m.set(k, []); m.get(k).push(c); }
  return Object.fromEntries([...m].map(([k, cs]) => [k, statsOf(cs, withAgent)]).sort((a, b) => (b[1].avg ?? 0) - (a[1].avg ?? 0)));
}

const small = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, { calls: v.calls, tokens: v.tokens, genMs: v.genMs, avg: v.avg }]));

// The speed block of a summary: the window (the last `days` days) and the current UTC day.
// -> { unit, windowDays, minOutput, overall, byAgent, byModel, perDay, today: { overall, byAgent, byModel } }
export function buildSpeed(records, now = Date.now(), days = 14) {
  const since = now - days * DAY_MS, today = dayOf(now);
  const calls = [];
  for (const r of records || []) { if (r && r.ts >= since) { const c = callOf(r); if (c) calls.push(c); } }
  const todays = calls.filter((c) => c.day === today);
  const perDay = {};
  for (const [d, cs] of [...groupDays(calls)].sort()) {
    perDay[d] = { overall: small({ all: statsOf(cs) }).all, byAgent: small(groupBy(cs, (c) => c.agent)), byModel: small(groupBy(cs, (c) => c.model)) };
  }
  return {
    unit: SPEED_UNIT,
    windowDays: days,
    minOutput: MIN_OUTPUT,
    overall: calls.length ? statsOf(calls) : null,
    byAgent: groupBy(calls, (c) => c.agent),
    byModel: groupBy(calls, (c) => c.model, true),
    perDay,
    today: { overall: todays.length ? statsOf(todays) : null, byAgent: groupBy(todays, (c) => c.agent), byModel: groupBy(todays, (c) => c.model, true) },
  };
}

function groupDays(calls) {
  const m = new Map();
  for (const c of calls) { if (!m.has(c.day)) m.set(c.day, []); m.get(c.day).push(c); }
  return m;
}

// ---------------------------------------------------------------------------
// The speed log: one line per summary write, so the history of the numbers is greppable.
// Bounded: above maxBytes the file is rewritten with its latest keepLines (the uploads.jsonl precedent).
// Writes are serialized per file: the tailer's summary timer and its pass loop can overlap.
// ---------------------------------------------------------------------------
export const SPEED_LOG_MAX_BYTES = 1024 * 1024;
export const SPEED_LOG_KEEP_LINES = 400;
const chains = new Map();

export function speedLogRecord(speed, now = Date.now()) {
  return { ts: now, at: new Date(now).toISOString(), unit: speed.unit, windowDays: speed.windowDays, overall: speed.overall, byAgent: speed.byAgent, byModel: speed.byModel, today: speed.today };
}

export function appendSpeedLog(file, record, { maxBytes = SPEED_LOG_MAX_BYTES, keepLines = SPEED_LOG_KEEP_LINES } = {}) {
  const prev = chains.get(file) || Promise.resolve();
  const run = prev.then(() => writeSpeedLog(file, record, { maxBytes, keepLines })).catch(() => {});
  chains.set(file, run);
  return run;
}

async function writeSpeedLog(file, record, { maxBytes, keepLines }) {
  const line = JSON.stringify(record) + '\n';
  await fsp.mkdir(dirname(file), { recursive: true });
  await fsp.appendFile(file, line);
  let st;
  try { st = await fsp.stat(file); } catch { return; }
  if (st.size <= maxBytes) return;
  const text = await fsp.readFile(file, 'utf8');
  const kept = text.split('\n').filter(Boolean).slice(-keepLines);
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, kept.join('\n') + '\n');
  await fsp.rename(tmp, file);
}
