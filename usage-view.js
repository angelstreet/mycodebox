// Server side of the usage view: reads usage-summary.json (written every minute by the ghosty-usage unit),
// caches it for ~30 s, and answers /api/usage and the per-session `usage` field of the status payload.
// Read-only; 404-safe (no file -> get() is null).
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { usageByLabel, sessionDays } from './public/usage.js';

// The tailer rewrites the summary every minute, even when the numbers did not move: generatedAt is the write time,
// not the numbers. The version of a summary is the hash of its content (generatedAt apart), so a caller that holds
// it is told "nothing changed" and gets no data at all (owner 2026-12-03: "ensure that we cache those info to not
// reload refresh and fetch all time").
const contentHash = (summary) => {
  const { generatedAt, ...rest } = summary;
  return createHash('sha1').update(JSON.stringify(rest)).digest('hex').slice(0, 16);
};
// The same, for a small piece of the payload that rides along (the meter, the advisories): same numbers, same fingerprint.
export const fingerprint = (o) => createHash('sha1').update(JSON.stringify(o)).digest('hex').slice(0, 12);

export function createUsage({ file, ttlMs = 30000, now = () => Date.now() } = {}) {
  let cached = null, at = 0, index = new Map(), inflight = null, hash = '', rowsOf = new Map(), since = new Map();
  async function load() {
    try {
      const raw = await fs.readFile(file, 'utf8');
      const parsed = JSON.parse(raw);
      cached = parsed;
      hash = contentHash(parsed);
    } catch { /* missing or half-written file: keep the last good summary in memory (null only if none was ever read) */ }
    at = now();
    index = usageByLabel(cached, now());
    rowsOf = new Map(); since = new Map();
    for (const r of cached?.perSession || []) rowsOf.set(r.session, [...(rowsOf.get(r.session) || []), r]);
  }
  // A tmux session name can be reused (owner 2026-12-04: a session created a minute ago showed 69.1M tok, the
  // tokens of yesterday's session of the same name). Given the current tmux session's creation time, a conversation
  // whose last turn came before it belongs to an earlier session of that name and is left out. A conversation that
  // goes on after it (a parked session resumed in a new tmux session) still counts whole.
  // A resumed session keeps its conversation, and that conversation's last turn can still be older than the new tmux
  // session (the agent has not answered yet): the live conversation of the pane is named by its trace id (`liveIds`),
  // and it counts whole even then (owner 2026-12-06: "when i resume a session i should still see the token"). A tmux
  // name that was reused runs another conversation, so it keeps nothing of the older one (owner 2026-12-04).
  const fields = (u) => u && ({
    todayCost: u.todayCost, todayTokens: u.todayTokens,
    todayInput: u.todayInput, todayOutput: u.todayOutput,
    todayCacheRead: u.todayCacheRead, todayCacheWrite: u.todayCacheWrite,
    todayFresh: u.todayFresh,
    totalCost: u.totalCost, totalTokens: u.totalTokens, windowDays: u.windowDays, outlier: u.outlier,
  });
  function sinceCreated(name, createdMs, liveIds) {
    const rows = rowsOf.get(name) || [];
    const live = new Set(liveIds || []);
    const older = (r) => Number.isFinite(Date.parse(r.last)) && Date.parse(r.last) < createdMs;
    if (!rows.some(older)) return index.get(name) || null;
    const key = `${name}|${createdMs}|${[...live].sort().join(',')}`;
    if (!since.has(key)) {
      const kept = rows.filter((r) => !older(r) || live.has(r.id));
      since.set(key, kept.length ? usageByLabel({ ...cached, perSession: kept }, now()).get(name) || null : null);
    }
    return since.get(key);
  }
  const refresh = () => (inflight ||= load().finally(() => { inflight = null; }));
  return {
    // fresh-enough summary or null; never throws
    async get() { if (!at || now() - at > ttlMs) await refresh(); return cached; },
    // sync, no I/O: the status payload field for one tmux session, or null. Call refresh via get() on a timer.
    // The token fields (today's split + the 14-day window total) are what the session list's token chip shows.
    // createdMs (optional): the current tmux session's creation time; conversations that ended before it are not counted.
    // liveIds (optional): the trace ids of the conversations running in that tmux session now. They count even when
    // their last turn came before it: a resumed session keeps its conversation (owner 2026-12-06).
    forSession(name, createdMs = null, liveIds = null) {
      return fields(Number.isFinite(createdMs) && createdMs > 0 ? sinceCreated(name, createdMs, liveIds) : index.get(name)) || null;
    },
    // /api/usage body: the summary plus the live sessions' entries ({ today, days[14] }); null without a file.
    // `since` is the version the caller already holds: when nothing changed (the payload is ~2 MB), the answer is
    // { unchanged: true } and the route sends no data at all. `extra` is the fingerprint of the parts of the payload
    // that ride along (the meter, the advisories): they are part of the version, so a caller that holds the version
    // holds them too.
    async body(liveNames = [], since = null, extra = '') {
      const summary = await this.get();
      if (!summary) return null;
      // the live sessions are sorted: their order is not stable, and the version must not move on its own
      const version = `${hash}|${[...(liveNames || [])].sort().join(',')}|${extra}`;
      if (since && since === version) return { unchanged: true, version };
      const sessions = {};
      for (const n of liveNames) {
        const u = index.get(n);
        if (u) sessions[n] = { ...u, days: sessionDays(summary, n, 14, now()) };
      }
      return { ...summary, sessions, version };
    },
    invalidate() { at = 0; },
    // The four token numbers of the sidebar footer (owner 2026-12-04), from the cached summary: no I/O, no new scan.
    // The days are UTC days, as the tailer buckets them; the week is the calendar week from Monday (lastWeek = the
    // previous Monday..Sunday), so the 14-day window always holds both. -> { today, yesterday, week, lastWeek } (tokens), or null without a summary.
    tokenDays() { return cached ? tokenDays(cached, now()) : null; },   // the exported function below (a method shorthand binds no name of its own)
  };
}
export function tokenDays(summary, nowMs) {
  // Whole days against whole days (owner 2026-12-11: "it matters at the end of the day did I spend more or less"): today
  // so far against all of yesterday, this week (Monday on) against all of last week (Monday..Sunday). No same-clock-time cut: early in
  // the morning that compared against a sliver of yesterday ("vs 2.0M") and was too hard to read.
  // The UTC day totals come from perDay, or from the tailer's hourly buckets when perDay is missing.
  const DAY = 86400000;
  const byDay = {};
  if (summary?.perDay && Object.keys(summary.perDay).length) for (const [d, v] of Object.entries(summary.perDay)) byDay[d] = Number(v?.total) || 0;
  else for (const [k, v] of Object.entries(summary?.perHour || {})) byDay[k.slice(0, 10)] = (byDay[k.slice(0, 10)] || 0) + (Number(v?.total) || 0);
  const sum = (from, to) => { let t = 0; for (let i = from; i < to; i++) t += byDay[new Date(nowMs - i * DAY).toISOString().slice(0, 10)] || 0; return t; };
  // calendar weeks (owner 2026-12-11): this week is Monday up to now, lastWeek is always the previous Monday..Sunday
  // (at most 13 days back, inside the 14-day window)
  const sinceMonday = (new Date(nowMs).getUTCDay() + 6) % 7;   // Monday 0 .. Sunday 6
  return { today: sum(0, 1), yesterday: sum(1, 2), week: sum(0, sinceMonday + 1), lastWeek: sum(sinceMonday + 1, sinceMonday + 8) };
}
export const usageFile = (env = process.env, stateDir) => env.USAGE_SUMMARY || join(stateDir, 'usage-summary.json');
