// Temporary holiday boost: an explicitly configured, automatically expiring exception to the
// owner-reserved Claude `default` account and to Discovery's daily promotion cap.
// Nothing here enables the boost by itself: a boost exists only when `holidayBoost` is set through
// the live settings API (POST /api/claude-accounts/settings) and is active while now < until.
// Expiry is evaluated at read time, with no timer or cron. Pure helpers only; no HTTP or quota I/O.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The owner's requested ceiling for the temporary boost (2027-01-03 15:00 CET = 14:00 UTC).
// Kept as documentation/tests metadata: the actual expiry is the `until` stored in settings.
export const HOLIDAY_BOOST_DEADLINE = '2027-01-03T14:00:00Z';
export const HOLIDAY_BOOST_FRESH_MS = 15 * 60e3;
export const HOLIDAY_BOOST_MAX_DAILY_CAP = 4;
export const DEFAULT_DAILY_CAP = 2;
const DEFAULT_ACCOUNT_ID = 'default';

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const plainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const finiteIn = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

function untilMs(boost) {
  if (!boost || typeof boost !== 'object') return NaN;
  if (typeof boost.until === 'number') return Number.isFinite(boost.until) ? boost.until : NaN;
  if (typeof boost.until !== 'string' || !boost.until.trim()) return NaN;
  return Date.parse(boost.until);
}

// Validate a holidayBoost body from the settings API. Returns the normalized stored object or null to clear.
export function validateHolidayBoostInput(raw) {
  if (raw === null) return null;
  if (!plainObject(raw)) throw badRequest('holidayBoost must be an object or null');
  const allowed = new Set(['until', 'weekMax', 'fiveHourMax', 'dailyCap']);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) throw badRequest(`holidayBoost.${key} is not supported`);
  }
  const ms = typeof raw.until === 'string' ? Date.parse(raw.until) : NaN;
  if (typeof raw.until !== 'string' || !raw.until.trim() || !Number.isFinite(ms)) {
    throw badRequest('holidayBoost.until must be an ISO-8601 date-time string');
  }
  if (!finiteIn(raw.weekMax, 0, 100)) throw badRequest('holidayBoost.weekMax must be a number between 0 and 100');
  if (!finiteIn(raw.fiveHourMax, 0, 100)) throw badRequest('holidayBoost.fiveHourMax must be a number between 0 and 100');
  if (raw.dailyCap !== undefined && !intIn(raw.dailyCap, 1, HOLIDAY_BOOST_MAX_DAILY_CAP)) {
    throw badRequest(`holidayBoost.dailyCap must be an integer between 1 and ${HOLIDAY_BOOST_MAX_DAILY_CAP}`);
  }
  return {
    until: raw.until.trim(),
    weekMax: raw.weekMax,
    fiveHourMax: raw.fiveHourMax,
    ...(raw.dailyCap !== undefined ? { dailyCap: raw.dailyCap } : {}),
  };
}

// Normalize a stored value read from disk. Invalid or absent values mean no boost (never active).
export function normalizeHolidayBoost(raw) {
  if (raw === undefined || raw === null) return null;
  try {
    return validateHolidayBoostInput(raw);
  } catch {
    return null;
  }
}

export function boostActive(boost, now = Date.now()) {
  const ms = untilMs(boost);
  return Number.isFinite(ms) && now < ms;
}

export function effectiveDailyCap({ baseCap = DEFAULT_DAILY_CAP, boost = null, now = Date.now() } = {}) {
  const base = Number.isInteger(baseCap) ? baseCap : DEFAULT_DAILY_CAP;
  const active = boostActive(boost, now);
  if (active && Number.isInteger(boost?.dailyCap)) return boost.dailyCap;
  return base;
}

// Parse one reading's windows into week and 5h percentages. Expired windows have reset (0%).
export function usageFromWindows(windows, now = Date.now()) {
  const ws = Array.isArray(windows) ? windows : [];
  let weekPct = null, fiveHourPct = null;
  for (const w of ws) {
    if (!w || typeof w !== 'object') continue;
    const rawName = String(w.name || '').trim().toLowerCase();
    const name = ['week', 'weekly', 'seven_day', '7d'].includes(rawName) ? 'week'
      : ['5h', 'five_hour', 'five-hour', '5-hour'].includes(rawName) ? '5h' : null;
    if (!name) continue;
    let pct = w.usedPercent;
    if (!Number.isFinite(pct)) pct = w.used_percentage;
    if (!Number.isFinite(pct)) continue;
    if (w.expired === true) pct = 0;
    if (Number.isFinite(w.resetsAt) && w.resetsAt * 1000 <= now) pct = 0;
    const rounded = Math.round(Number(pct) * 10) / 10;
    if (name === 'week') weekPct = rounded; else fiveHourPct = rounded;
  }
  return { weekPct, fiveHourPct };
}

// Read a status-line rate-limits JSON object (claude-rate-limits.json shape).
export function usageFromRateJson(j, now = Date.now()) {
  if (!j || typeof j !== 'object') return null;
  const rl = j.rate_limits || j;
  const windows = [];
  for (const [k, name] of [['five_hour', '5h'], ['seven_day', 'week']]) {
    const w = rl[k];
    if (!w || typeof w !== 'object' || !Number.isFinite(w.used_percentage)) continue;
    const resetsAt = Number.isFinite(w.resets_at) ? w.resets_at : null;
    const expired = resetsAt != null && resetsAt * 1000 <= now;
    windows.push({ name, usedPercent: expired ? 0 : w.used_percentage, ...(expired ? { expired: true } : {}) });
  }
  return windows;
}

function atOf(raw) {
  if (Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const t = Date.parse(raw);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

// Build a usage verdict from one reading { windows, at, blocked?, reason? }.
export function usageFromReading({ windows, at, blocked = false, reason = null, freshMs = HOLIDAY_BOOST_FRESH_MS, now = Date.now() } = {}) {
  const t = atOf(at);
  const fresh = Number.isFinite(t) && (now - t) < freshMs;
  const { weekPct, fiveHourPct } = usageFromWindows(windows, now);
  if (!Number.isFinite(t)) return { ok: false, fresh: false, at: null, weekPct, fiveHourPct, reason: 'default usage missing' };
  if (!fresh) return { ok: false, fresh: false, at: t, weekPct, fiveHourPct, reason: 'default usage stale' };
  if (blocked) return { ok: false, fresh: true, at: t, weekPct, fiveHourPct, blocked: true, reason: reason || 'default account is unavailable' };
  if (!Number.isFinite(weekPct) || !Number.isFinite(fiveHourPct)) {
    return { ok: false, fresh: true, at: t, weekPct, fiveHourPct, reason: 'default week or 5h usage missing' };
  }
  return { ok: true, fresh: true, at: t, weekPct, fiveHourPct, reason: null };
}

// Find the freshest reading of the default account's week and 5h usage across the quota view,
// the claudeAccounts view and the status-line rate file. Missing/stale readings are never treated
// as zero: callers fail closed when no fresh reading exists.
export function readDefaultUsage({ stateDir = null, quota = null, claudeAccounts = null, now = Date.now(), freshMs = HOLIDAY_BOOST_FRESH_MS, marks = null } = {}) {
  const candidates = [];
  const view = typeof claudeAccounts === 'function' ? claudeAccounts() : claudeAccounts;
  const q = typeof quota === 'function' ? quota() : quota;
  let viewBlocked = false, viewBlockedAt = null, viewBlockedReason = null;

  const qPlan = Array.isArray(q?.plans) ? q.plans.find((p) => p && p.plan === 'claude') : null;
  if (qPlan && qPlan.stale !== true) {
    const acct = Array.isArray(qPlan.accounts) ? qPlan.accounts.find((a) => a && a.id === DEFAULT_ACCOUNT_ID) : null;
    if (acct) {
      const at = atOf(acct.at) ?? (qPlan.account === DEFAULT_ACCOUNT_ID ? atOf(qPlan.at) : null);
      if (Number.isFinite(at) && Array.isArray(acct.windows) && acct.windows.length) {
        const blocked = acct.exhausted === true || (acct.mark && acct.mark.until > now);
        candidates.push({ windows: acct.windows, at, blocked, reason: acct.mark?.reason || acct.why || null, source: 'quota-account' });
      }
    } else if (qPlan.account === DEFAULT_ACCOUNT_ID && Number.isFinite(atOf(qPlan.at)) && Array.isArray(qPlan.windows) && qPlan.windows.length) {
      candidates.push({ windows: qPlan.windows, at: atOf(qPlan.at), blocked: false, reason: null, source: 'quota' });
    }
  }

  if (view && Array.isArray(view.accounts)) {
    const a = view.accounts.find((x) => x && x.id === DEFAULT_ACCOUNT_ID);
    if (a) {
      const at = atOf(a.at);
      const markBlocked = a.exhausted === true || (a.mark && a.mark.until > now);
      const atMs = Number.isFinite(a.mark?.at) ? a.mark.at : null;
      // A mark without a newer usage reading blocks the default account.
      if (markBlocked) { viewBlocked = true; viewBlockedAt = atMs; viewBlockedReason = a.mark?.reason || a.why || null; }
      if (Number.isFinite(at) && Array.isArray(a.windows) && a.windows.length) {
        const blocked = a.exhausted === true || (a.mark && a.mark.until > now && (!Number.isFinite(at) || !Number.isFinite(atMs) || atMs >= at));
        candidates.push({ windows: a.windows, at, blocked, reason: a.mark?.reason || a.why || null, source: 'view' });
      }
    }
  }

  if (stateDir) {
    try {
      const j = JSON.parse(readFileSync(join(stateDir, 'claude-rate-limits.json'), 'utf8'));
      const at = atOf(j?.at);
      const windows = usageFromRateJson(j, now);
      if (Number.isFinite(at) && windows && windows.length) {
        candidates.push({ windows, at, blocked: false, reason: null, source: 'rate-file' });
      }
    } catch { /* no reading yet */ }
  }

  let effectiveMarks = marks;
  if (!effectiveMarks && stateDir) {
    try {
      const acctFile = JSON.parse(readFileSync(join(stateDir, 'claude-accounts.json'), 'utf8'));
      effectiveMarks = acctFile?.marks || null;
    } catch { /* no account file yet */ }
  }
  const mark = effectiveMarks && typeof effectiveMarks === 'object' ? effectiveMarks[DEFAULT_ACCOUNT_ID] : null;
  const markActive = !!(mark && Number.isFinite(mark.until) && mark.until > now);
  const markAt = Number.isFinite(mark?.at) ? mark.at : null;
  if (markActive) viewBlocked = true;

  const fresh = candidates.filter((c) => Number.isFinite(c.at) && (now - c.at) < freshMs)
    .sort((a, b) => b.at - a.at);
  const newest = candidates.slice().sort((a, b) => b.at - a.at)[0] || null;
  if (!fresh.length) {
    const t = newest ? newest.at : null;
    return { ok: false, fresh: false, at: t, weekPct: newest ? usageFromWindows(newest.windows, now).weekPct : null,
      fiveHourPct: newest ? usageFromWindows(newest.windows, now).fiveHourPct : null, reason: t == null ? 'default usage missing' : 'default usage stale' };
  }
  const best = fresh[0];
  let blocked = best.blocked === true;
  let reason = best.reason || null;
  if (viewBlocked && !(Number.isFinite(viewBlockedAt) && best.at > viewBlockedAt)) {
    blocked = true; reason = reason || viewBlockedReason || 'default account is exhausted';
  }
  if (markActive && !(Number.isFinite(markAt) && best.at > markAt)) {
    blocked = true; reason = reason || mark.reason || 'default account is marked exhausted';
  }
  return usageFromReading({ windows: best.windows, at: best.at, blocked, reason, freshMs, now });
}

// Effective holiday boost status for a given reading/usage. Exposes both the configured thresholds
// and the live default usage/eligibility so the budget and settings endpoints can show it.
export function holidayStatus({ boost: rawBoost = null, usage = null, now = Date.now(), baseDailyCap = undefined } = {}) {
  const boost = normalizeHolidayBoost(rawBoost);
  const configured = !!boost;
  const active = configured && boostActive(boost, now);
  const weekPct = Number.isFinite(usage?.weekPct) ? usage.weekPct : null;
  const fiveHourPct = Number.isFinite(usage?.fiveHourPct) ? usage.fiveHourPct : null;
  const fresh = usage?.fresh === true;
  let eligible = false, reason = null;
  if (!configured) {
    reason = 'not configured';
  } else if (!active) {
    reason = 'expired';
  } else if (!usage || usage.ok !== true) {
    reason = usage?.reason || 'default usage unavailable';
  } else if (weekPct >= boost.weekMax) {
    reason = `default week usage ${weekPct}% >= ${boost.weekMax}%`;
  } else if (fiveHourPct >= boost.fiveHourMax) {
    reason = `default 5h usage ${fiveHourPct}% >= ${boost.fiveHourMax}%`;
  } else {
    eligible = true;
  }
  const out = {
    configured,
    active,
    until: boost ? boost.until : null,
    weekMax: boost ? boost.weekMax : null,
    fiveHourMax: boost ? boost.fiveHourMax : null,
    dailyCap: boost && Number.isInteger(boost.dailyCap) ? boost.dailyCap : null,
    defaultWeekPct: weekPct,
    defaultFiveHourPct: fiveHourPct,
    defaultWeekUsagePct: weekPct,
    defaultFiveHourUsagePct: fiveHourPct,
    weekPct,
    fiveHourPct,
    weekUsagePct: weekPct,
    fiveHourUsagePct: fiveHourPct,
    defaultEligible: eligible,
    eligible,
    fresh: fresh === true,
    reason,
    default: { weekPct, fiveHourPct, eligible, fresh: fresh === true, reason },
  };
  if (Number.isInteger(baseDailyCap)) out.effectiveDailyCap = effectiveDailyCap({ baseCap: baseDailyCap, boost, now });
  return out;
}

export function readHolidayBoostFile(file) {
  if (!file) return null;
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    return normalizeHolidayBoost(j?.holidayBoost);
  } catch {
    return null;
  }
}
