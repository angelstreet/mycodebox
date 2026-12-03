// Server side of the usage view: reads usage-summary.json (written every minute by the ghosty-usage unit),
// caches it for ~30 s, and answers /api/usage and the per-session `usage` field of the status payload.
// Read-only; 404-safe (no file -> get() is null).
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { usageByLabel, sessionDays } from './public/usage.js';

export function createUsage({ file, ttlMs = 30000, now = () => Date.now() } = {}) {
  let cached = null, at = 0, index = new Map(), inflight = null;
  async function load() {
    try {
      const raw = await fs.readFile(file, 'utf8');
      cached = JSON.parse(raw);
    } catch { /* missing or half-written file: keep the last good summary in memory (null only if none was ever read) */ }
    at = now();
    index = usageByLabel(cached, now());
  }
  const refresh = () => (inflight ||= load().finally(() => { inflight = null; }));
  return {
    // fresh-enough summary or null; never throws
    async get() { if (!at || now() - at > ttlMs) await refresh(); return cached; },
    // sync, no I/O: the status payload field for one tmux session, or null. Call refresh via get() on a timer.
    // The token fields (today's split + the 14-day window total) are what the session list's token chip shows.
    forSession(name) {
      const u = index.get(name);
      if (!u) return null;
      return {
        todayCost: u.todayCost, todayTokens: u.todayTokens,
        todayInput: u.todayInput, todayOutput: u.todayOutput,
        todayCacheRead: u.todayCacheRead, todayCacheWrite: u.todayCacheWrite,
        todayFresh: u.todayFresh,
        totalCost: u.totalCost, totalTokens: u.totalTokens, windowDays: u.windowDays, outlier: u.outlier,
      };
    },
    // /api/usage body: the summary plus the live sessions' entries ({ today, days[14] }); null without a file.
    // `since` is the version the caller already holds: when nothing changed (the summary is rewritten every minute,
    // the payload is ~2 MB), the answer is { unchanged: true } and the route sends no data at all
    // (owner 2026-12-03: "ensure that we cache those info to not reload refresh and fetch all time").
    async body(liveNames = [], since = null) {
      const summary = await this.get();
      if (!summary) return null;
      const version = `${summary.generatedAt || ''}|${(liveNames || []).join(',')}`;
      if (since && since === version) return { unchanged: true, version };
      const sessions = {};
      for (const n of liveNames) {
        const u = index.get(n);
        if (u) sessions[n] = { ...u, days: sessionDays(summary, n, 14, now()) };
      }
      return { ...summary, sessions, version };
    },
    invalidate() { at = 0; },
  };
}
export const usageFile = (env = process.env, stateDir) => env.USAGE_SUMMARY || join(stateDir, 'usage-summary.json');
