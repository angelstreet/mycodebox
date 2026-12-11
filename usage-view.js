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
    // The days are UTC days, as the tailer buckets them; the week is a rolling 7 days (lastWeek = the 7 before), so the
    // 14-day window fits exactly. -> { today, yesterday, week, lastWeek, sameTime } (tokens), or null without a summary.
    tokenDays() { return cached ? tokenDays(cached, now()) : null; },   // the exported function below (a method shorthand binds no name of its own)
  };
}
export function tokenDays(summary, nowMs) {
  const DAY = 86400000;
  const hours = summary?.perHour && Object.keys(summary.perHour).length ? summary.perHour : null;
  if (hours) {
    // The tailer's hourly buckets: every day is cut at the same clock time, so the partial today is measured against
    // yesterday at the same hour instead of against yesterday's whole day (which reads as a huge drop every morning).
    const now = new Date(nowMs);
    const h = now.getUTCHours();
    const frac = (now.getUTCMinutes() * 60 + now.getUTCSeconds()) / 3600;   // how much of the current hour has passed
    const upTo = (ms, whole = false) => {
      const day = new Date(ms).toISOString().slice(0, 10);
      let t = 0;
      for (let i = 0; i < h; i++) t += Number(hours[`${day}T${String(i).padStart(2, '0')}`]?.total) || 0;
      // the current hour: today's holds only what happened so far, so it counts whole (the footer's "today" is the
      // day-to-date, the same figure the usage page shows); the other days are pro rata, the same share of the hour
      // as today has, so every day is cut at the same clock time
      return t + (Number(hours[`${day}T${String(h).padStart(2, '0')}`]?.total) || 0) * (whole ? 1 : frac);
    };
    const sum = (from, to) => { let t = 0; for (let i = from; i < to; i++) t += upTo(nowMs - i * DAY, i === 0); return Math.round(t); };
    // the whole-day totals beside the same-time ones (owner 2026-12-11: "vs 2.0M" early in the morning read as a lost
    // day, it was yesterday up to this clock time): the footer's tooltip shows both
    const whole = (from, to) => { let t = 0; for (let i = from; i < to; i++) { const day = new Date(nowMs - i * DAY).toISOString().slice(0, 10); for (let j = 0; j < 24; j++) t += Number(hours[`${day}T${String(j).padStart(2, '0')}`]?.total) || 0; } return t; };
    return { today: sum(0, 1), yesterday: sum(1, 2), week: sum(0, 7), lastWeek: sum(7, 14), sameTime: true, yesterdayWhole: whole(1, 2), lastWeekWhole: whole(7, 14) };
  }
  // An older tailer (no hourly buckets): the day's totals, so today is a partial day against yesterday's whole one.
  const sum = (from, to) => { let t = 0; for (let i = from; i < to; i++) t += Number(summary?.perDay?.[new Date(nowMs - i * DAY).toISOString().slice(0, 10)]?.total) || 0; return t; };
  return { today: sum(0, 1), yesterday: sum(1, 2), week: sum(0, 7), lastWeek: sum(7, 14), sameTime: false };
}
export const usageFile = (env = process.env, stateDir) => env.USAGE_SUMMARY || join(stateDir, 'usage-summary.json');
