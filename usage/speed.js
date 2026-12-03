// Token speed: how fast tokens are burned, per provider and per model (owner 2026-12-03).
//
// Speed = tokens per second of ACTIVE time. Active time is the same 5-minute-slot active time the usage view
// already uses for "cost per active hour" (usage/ingest.js): the idle wait between two turns does not count, so a
// session left open overnight is not reported as slow.
//
// The unit of observation is a (session, model) pair: the tokens that model produced in that session, over the
// 5-minute slots in which that model was active. From the pairs of a group (a provider, or a model):
//
//   avg     the mean speed of the group's pairs          (min <= avg <= max, always)
//   min     the slowest pair of the group
//   max     the fastest pair of the group
//   median  the middle pair of the group
//   throughput  the pooled speed: the group's tokens over the group's active time (the union of its slots). Two
//               sessions of the same model active in the same slot add their tokens but share the slot, so this
//               can be higher than max.
//
// A pair with no token has no speed and is left out (never a zero). A group with no active time has no speed.
//
// buildSpeed is pure. The caller stores the result (usage-summary.json) and logs it (usage-speed.jsonl).
import { promises as fsp } from 'node:fs';
import { dirname } from 'node:path';

export const SPEED_UNIT = 'tok/s';
export const SLOT_MS = 300000;          // 5-minute slots with activity (the usage view's active hours)
const DAY_MS = 86400000;
const dayOf = (ts) => new Date(ts).toISOString().slice(0, 10);

const tokensOf = (u) => (u.input || 0) + (u.output || 0) + (u.cache_read || 0) + (u.cache_write_5m || 0) + (u.cache_write_1h || 0);
const perSecond = (tokens, ms) => (ms > 0 ? tokens / (ms / 1000) : null);
const round = (v) => (v == null ? null : Math.round(v));

// The pairs of one window: key -> { agent, model, session, tokens, slots:Set, todayTokens, todaySlots:Set }.
function pairsOf(records, since, today) {
  const out = new Map();
  for (const r of records) {
    if (!r || !Number.isFinite(r.ts) || r.ts < since) continue;
    const session = r.trace || r.label || r.session || 'unknown';
    const model = r.model || 'unknown';
    const key = `${session}\u0000${model}`;
    let p = out.get(key);
    if (!p) out.set(key, p = { agent: r.agent || 'unknown', model, session, tokens: 0, slots: new Set(), todayTokens: 0, todaySlots: new Set() });
    const slot = Math.floor(r.ts / SLOT_MS);
    const tokens = tokensOf(r.usage || {});
    p.tokens += tokens;
    p.slots.add(slot);
    if (dayOf(r.ts) === today) { p.todayTokens += tokens; p.todaySlots.add(slot); }
  }
  return out;
}

// One group (a provider or a model) over its pairs. tokensOfPair / slotsOfPair pick the window (all, or today).
function groupOf(pairs, keyOf, tokensOfPair, slotsOfPair) {
  const groups = new Map();
  for (const p of pairs.values()) {
    const tokens = tokensOfPair(p);
    const slots = slotsOfPair(p);
    if (!(tokens > 0) || !slots.size) continue;   // no token, no speed: never a zero
    const key = keyOf(p);
    let g = groups.get(key);
    if (!g) groups.set(key, g = { agent: p.agent, sessions: new Set(), pairs: 0, tokens: 0, slots: new Set(), speeds: [] });
    g.sessions.add(p.session);
    g.pairs++;
    g.tokens += tokens;
    for (const s of slots) g.slots.add(s);
    const sp = perSecond(tokens, slots.size * SLOT_MS);
    if (sp != null) g.speeds.push(sp);
  }
  const out = {};
  for (const [key, g] of groups) {
    const speeds = g.speeds.sort((a, b) => a - b);
    const mid = speeds.length >> 1;
    const activeMs = g.slots.size * SLOT_MS;
    out[key] = {
      sessions: g.sessions.size,
      pairs: g.pairs,
      tokens: g.tokens,
      activeMs,
      // avg / min / max / median are one population: the speeds of the group's own (session, model) pairs,
      // so avg always sits between min and max.
      avg: round(speeds.reduce((a, b) => a + b, 0) / speeds.length),
      min: round(speeds[0]),
      max: round(speeds[speeds.length - 1]),
      median: round(speeds.length % 2 ? speeds[mid] : (speeds[mid - 1] + speeds[mid]) / 2),
      // throughput is the pooled speed: the group's tokens over its active time (the union of its slots). Two
      // sessions of the same model active in the same slot add their tokens but share the slot, so this can be
      // higher than max (a pair's speed).
      throughput: round(perSecond(g.tokens, activeMs)),
      agent: g.agent,
    };
  }
  return out;
}

// The provider groups carry no agent field: the key is the agent.
const withoutAgent = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => { const { agent, ...rest } = v; return [k, rest]; }));

// The speed of every day of the window, computed on that day's records only: a day has its own
// (session, model) pairs, so its average is that day's own average (the window's average mixes days).
// The day keeps only what the chart needs: sessions, tokens and min / avg / max.
export function buildPerDaySpeed(records, since) {
  const days = new Map();
  for (const r of records || []) {
    if (!r || !Number.isFinite(r.ts) || r.ts < since) continue;
    const d = dayOf(r.ts);
    const list = days.get(d);
    if (list) list.push(r); else days.set(d, [r]);
  }
  const lean = (m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { sessions: v.sessions, tokens: v.tokens, min: v.min, avg: v.avg, max: v.max, agent: v.agent }]));
  const out = {};
  for (const [d, recs] of days) {
    const pairs = pairsOf(recs, 0, d);
    const all = groupOf(pairs, () => 'all', (p) => p.tokens, (p) => p.slots).all;
    out[d] = {
      overall: all ? { sessions: all.sessions, tokens: all.tokens, min: all.min, avg: all.avg, max: all.max } : null,
      byAgent: lean(groupOf(pairs, (p) => p.agent, (p) => p.tokens, (p) => p.slots)),
      byModel: lean(groupOf(pairs, (p) => p.model, (p) => p.tokens, (p) => p.slots)),
    };
  }
  return out;
}

// The speed block of a summary: the window (the last `days` days) and the current UTC day.
// -> { unit, windowDays, byAgent, byModel, perDay, today: { byAgent, byModel } }
export function buildSpeed(records, now = Date.now(), days = 14) {
  const since = now - days * DAY_MS, today = dayOf(now);
  const pairs = pairsOf(records || [], since, today);
  const byAgent = groupOf(pairs, (p) => p.agent, (p) => p.tokens, (p) => p.slots);
  const byModel = groupOf(pairs, (p) => p.model, (p) => p.tokens, (p) => p.slots);
  const todayAgent = groupOf(pairs, (p) => p.agent, (p) => p.todayTokens, (p) => p.todaySlots);
  const todayModel = groupOf(pairs, (p) => p.model, (p) => p.todayTokens, (p) => p.todaySlots);
  // everything together: the tokens of the window over its active time (the union of every slot), and the
  // spread over all the pairs. This is the headline figure.
  const overall = groupOf(pairs, () => 'all', (p) => p.tokens, (p) => p.slots).all || null;
  const todayOverall = groupOf(pairs, () => 'all', (p) => p.todayTokens, (p) => p.todaySlots).all || null;
  return {
    unit: SPEED_UNIT,
    windowDays: days,
    overall: overall ? withoutAgent({ all: overall }).all : null,
    byAgent: withoutAgent(byAgent),
    byModel,
    // the same groups day by day: the usage page's speed chart (owner 2026-12-03)
    perDay: buildPerDaySpeed(records, since),
    today: { overall: todayOverall ? withoutAgent({ all: todayOverall }).all : null, byAgent: withoutAgent(todayAgent), byModel: todayModel },
  };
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
  return { ts: now, at: new Date(now).toISOString(), unit: speed.unit, windowDays: speed.windowDays, byAgent: speed.byAgent, byModel: speed.byModel, today: speed.today };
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
