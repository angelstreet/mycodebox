// Per-lane MiniMax spend (owner 2026-12-03, suggestion 1): the meter answers "which session", the owner asks "which
// job", so the session table had to be pasted by hand. A lane is a family of sessions: the dated runs of one job
// (rtsp-nightly-20261202-0545, rtsp-nightly-20261201-0545) are one lane, so the cost of a job is a line in a table.
// Pure functions: the meter's per-session rows in, per-lane aggregates out. No clock, no ledger, no plan here;
// scripts/lane-spend-report.js does the reading.

const DATE_TIME_RE = /-(\d{8})-(\d{4})$/;
const DATE_RE = /-(\d{8})$/;
const MODELS = ['m3', 'flash', 'other'];

// A plausible date (YYYYMMDD) and clock (HHMM): a label that only looks like one keeps its suffix.
const isDate = (s) => { const y = +s.slice(0, 4), mo = +s.slice(4, 6), d = +s.slice(6, 8); return y >= 2000 && y < 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31; };
const isClock = (s) => { const h = +s.slice(0, 2), m = +s.slice(2); return h < 24 && m < 60; };

// The lane an exact override pins a label to, or null. A key that starts with _ is a comment, never a label.
function pinnedLane(name, overrides) {
  if (!overrides || typeof overrides !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(overrides, name)) return null;
  const v = overrides[name];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

// The lane of one session label:
//   - an exact override wins (usage/lane-overrides.json): a session whose name does not follow the pattern is pinned;
//   - else one trailing date (-YYYYMMDD), with an optional trailing time right after it (-HHMM), is stripped;
//   - a label with no such suffix is its own lane.
export function laneOf(label, overrides = {}) {
  const name = String(label ?? '');
  const pinned = pinnedLane(name, overrides);
  if (pinned) return pinned;
  const dt = name.match(DATE_TIME_RE);
  if (dt && isDate(dt[1]) && isClock(dt[2])) return name.slice(0, dt.index) || name;
  const d = name.match(DATE_RE);
  if (d && isDate(d[1])) return name.slice(0, d.index) || name;
  return name;
}

const model0 = () => ({ calls: 0, newTokens: 0, cacheRead: 0 });
const box0 = () => ({ calls: 0, newTokens: 0, cacheRead: 0, byModel: { m3: model0(), flash: model0(), other: model0() } });

// One bucket into another (the meter counts 24 h at a time, so a longer window is several of its buckets).
function addBox(acc, box) {
  acc.calls += box?.calls || 0;
  acc.newTokens += box?.newTokens || 0;
  acc.cacheRead += box?.cacheRead || 0;
  for (const k of MODELS) {
    const m = box?.byModel?.[k];
    if (!m) continue;
    acc.byModel[k].calls += m.calls || 0;
    acc.byModel[k].newTokens += m.newTokens || 0;
    acc.byModel[k].cacheRead += m.cacheRead || 0;
  }
}

// The share of each lane in the window's calls: from the lanes' own totals (never an average of per-session shares),
// one decimal, and the column sums to exactly 100 (the rounding residual goes to the largest lane).
function setShares(lanes, total) {
  if (!total) { for (const l of lanes) l.share = 0; return; }
  const rounded = lanes.map((l) => Math.round((l.calls / total) * 1000) / 10);
  const sum = rounded.reduce((a, b) => a + b, 0);
  const residual = Math.round((100 - sum) * 10) / 10;
  if (residual) {
    let big = 0;
    for (let i = 1; i < lanes.length; i++) if (lanes[i].calls > lanes[big].calls) big = i;
    rounded[big] = Math.round((rounded[big] + residual) * 10) / 10;
  }
  lanes.forEach((l, i) => { l.share = rounded[i]; });
}

// The meter's per-session rows -> per-lane totals for one of its buckets ('window' = the 5 h plan window, 'h24' = the
// last 24 h). A lane with no call in that bucket is not in it. Lanes are sorted by calls desc.
// -> { calls, newTokens, cacheRead, totalTokens, lanes: [{ lane, sessions[], calls, newTokens, cacheRead, totalTokens, share, byModel }] }
export function laneAggregate(sessions, bucket = 'window', overrides = {}) {
  const byLane = new Map();
  for (const s of sessions || []) {
    const box = s?.[bucket] || {};
    const calls = box.calls || 0;
    if (!calls) continue;
    const lane = laneOf(s.name, overrides);
    let l = byLane.get(lane);
    if (!l) {
      l = { lane, sessions: [], calls: 0, newTokens: 0, cacheRead: 0, totalTokens: 0, share: 0, byModel: { m3: model0(), flash: model0(), other: model0() } };
      byLane.set(lane, l);
    }
    addBox(l, box);
    l.sessions.push({ name: s.name, calls });
  }
  const lanes = [...byLane.values()];
  for (const l of lanes) {
    l.totalTokens = l.newTokens + l.cacheRead;
    l.sessions = l.sessions.sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name)).map((x) => x.name);
  }
  lanes.sort((a, b) => b.calls - a.calls || a.lane.localeCompare(b.lane));
  const calls = lanes.reduce((n, l) => n + l.calls, 0);
  const newTokens = lanes.reduce((n, l) => n + l.newTokens, 0);
  const cacheRead = lanes.reduce((n, l) => n + l.cacheRead, 0);
  setShares(lanes, calls);
  return { calls, newTokens, cacheRead, totalTokens: newTokens + cacheRead, lanes };
}

// Both views of the meter's rows: the 5 h plan window and the last 24 h.
export function laneSpend(sessions, { overrides = {} } = {}) {
  return { window: laneAggregate(sessions, 'window', overrides), h24: laneAggregate(sessions, 'h24', overrides) };
}

// Several lists of per-session rows (the meter's buckets over several windows) -> one list, summed per session.
// The meter counts 24 h at a time, so a longer window is several of its buckets: this merges them without touching
// the meter's own semantics.
export function mergeSessions(lists) {
  const by = new Map();
  for (const list of lists || []) {
    for (const s of list || []) {
      let cur = by.get(s.name);
      if (!cur) by.set(s.name, cur = { name: s.name, window: box0(), h24: box0() });
      addBox(cur.window, s.window);
      addBox(cur.h24, s.h24);
    }
  }
  return [...by.values()];
}
