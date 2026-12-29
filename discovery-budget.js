// Discovery budget: SUBSCRIPTIONS ONLY (locked owner override), plus the prepaid Vercel AI Gateway seat when it
// has credit and is unexpired (first in fill order; prepaid, hard stop at remaining credit, never overage).
// Fill order is strictly AI Gateway (when eligible) -> MiniMax -> Codex -> Claude team1/team2 (fresh reading < 15 min) -> OpenCode Go (< 85% of month).
// Metered seats (Anthropic API A/B, OpenRouter, any USD spend) are hard-excluded: no metered spend guard, no USD cap.
// Claude `default` is reserved for the owner and never used by Discovery.
import fs from 'node:fs';
import { join } from 'node:path';
import { LIMIT_PCT, rateFile, windowsOf } from './claude-accounts.js';
import { holidayStatus, readDefaultUsage, HOLIDAY_BOOST_FRESH_MS, effectiveDailyCap, normalizeHolidayBoost, readHolidayBoostFile, DEFAULT_DAILY_CAP } from './holiday-boost.js';
import { aiGatewayStatus, AI_GATEWAY_SEAT } from './ai-gateway.js';

export const FILL_ORDER = Object.freeze(['minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go']);
export const RESERVED_FOR_OWNER = Object.freeze(['claude:default']);
export const CAP_RANGE_PCT = Object.freeze([10, 15]);
export const DEFAULT_OPENCODE_MONTH_LIMIT_PCT = 85;
export const DEFAULT_CLAUDE_FRESH_MS = 15 * 60e3;
export const POOL_BASIS = 'share of the eligible subscription pool window consumed by Discovery runs';
// Approved/handed_off pool shares age out after this activity window so a reset quota window is not
// permanently blocked by old runs; queued reservations always count until decided.
export const POOL_ACTIVITY_WINDOW_MS = 7 * 86400e3;

export const SEAT_LABELS = Object.freeze({
  minimax: 'MiniMax',
  codex: 'Codex',
  'claude:team1': 'Claude Team1',
  'claude:team2': 'Claude Team2',
  'claude:default': 'Claude Max',
  'opencode-go': 'OpenCode Go',
  [AI_GATEWAY_SEAT]: 'AI Gateway',
});

const round2 = (n) => Math.round(n * 100) / 100;

export function seatLabel(seat) {
  return SEAT_LABELS[seat] || String(seat || '');
}

// Metered seats: Anthropic API (A/B or any account) and OpenRouter, in any spelling.
export function isMeteredSeat(seat) {
  const s = String(seat || '').trim().toLowerCase();
  if (!s) return false;
  return s === 'openrouter' || s.startsWith('openrouter:') || s.startsWith('openrouter-')
    || s === 'anthropic-api' || s.startsWith('anthropic-api:') || s.startsWith('anthropic-api-');
}

export function isReservedSeat(seat) {
  const s = String(seat || '').trim().toLowerCase();
  return s === 'claude:default' || RESERVED_FOR_OWNER.includes(s);
}

function planOf(quota, planName) {
  const plans = Array.isArray(quota?.plans) ? quota.plans : [];
  return plans.find((p) => p && p.plan === planName) || null;
}

function planView(quota) {
  return typeof quota === 'function' ? quota() : quota;
}

function viewOf(claudeAccounts) {
  return typeof claudeAccounts === 'function' ? claudeAccounts() : claudeAccounts;
}

// A seat's windows are usable when they exist, have known percentages and no window is at/above the
// exhaustion limit (LIMIT_PCT = 99, same as claude-accounts). Unlimited windows do not block.
function headroomOf(windows) {
  const ws = Array.isArray(windows) ? windows.filter((w) => w && typeof w === 'object') : [];
  if (!ws.length) return { ok: false, why: 'no window reading' };
  const known = ws.filter((w) => Number.isFinite(w.usedPercent));
  if (!known.length) return { ok: false, why: 'no usable window reading' };
  const exhausted = ws.some((w) => w.unlimited !== true && Number.isFinite(w.usedPercent) && w.usedPercent >= LIMIT_PCT);
  const usedPct = Math.round(Math.max(...known.map((w) => w.usedPercent)));
  if (exhausted) return { ok: false, why: 'exhausted', usedPct };
  return { ok: true, usedPct };
}

function freshAt(at, now, freshMs) {
  return Number.isFinite(at) && (now - at) < freshMs;
}

function freshWhy(at, freshMs) {
  if (!Number.isFinite(at)) return 'no reading';
  const mins = Math.max(1, Math.round(freshMs / 60000));
  return `reading older than ${mins} min`;
}

function rateFileReading(stateDir, id, now) {
  if (!stateDir) return null;
  try {
    const j = JSON.parse(fs.readFileSync(rateFile(stateDir, id), 'utf8'));
    if (!j || typeof j !== 'object') return null;
    const at = Number.isFinite(Number(j.at)) ? Number(j.at) : (Date.parse(j.at) || null);
    return { windows: windowsOf(j, now), at, mark: null, exhausted: false, why: null };
  } catch {
    return null;
  }
}

function claudeAccountReading(id, { quota, claudeAccounts, stateDir, now }) {
  const view = viewOf(claudeAccounts);
  const vAcct = Array.isArray(view?.accounts) ? view.accounts.find((a) => a && a.id === id) : null;
  const qPlan = planOf(planView(quota), 'claude');
  const qAcct = Array.isArray(qPlan?.accounts) ? qPlan.accounts.find((a) => a && a.id === id) : null;
  const fromView = (a) => ({ windows: Array.isArray(a.windows) ? a.windows : [], at: Number.isFinite(a.at) ? a.at : null, mark: a.mark || null, exhausted: a.exhausted === true, why: a.why || null });
  if (vAcct && (vAcct.windows?.length || Number.isFinite(vAcct.at))) return fromView(vAcct);
  if (qAcct && (qAcct.windows?.length || Number.isFinite(qAcct.at))) return fromView(qAcct);
  const file = rateFileReading(stateDir, id, now);
  if (file) return file;
  if (vAcct) return fromView(vAcct);
  if (qAcct) return fromView(qAcct);
  return null;
}

// One seat status row exactly as GET /api/discovery/budget expects.
function claudeSeatStatus(seat, opts) {
  const { now, freshMs, quota, claudeAccounts, stateDir } = opts;
  const id = seat.slice('claude:'.length);
  const info = claudeAccountReading(id, { quota, claudeAccounts, stateDir, now });
  if (!info) return { seat, kind: 'refreshing', eligible: false, fresh: false, why: 'no reading' };
  const hr = headroomOf(info.windows);
  const fresh = freshAt(info.at, now, freshMs);
  if (info.exhausted || info.mark) {
    return { seat, kind: 'refreshing', eligible: false, fresh, why: info.why || info.mark?.reason || 'limit reached' };
  }
  if (!fresh) return { seat, kind: 'refreshing', eligible: false, fresh: false, why: freshWhy(info.at, freshMs) };
  if (!hr.ok) return { seat, kind: 'refreshing', eligible: false, fresh: true, why: hr.why };
  return { seat, kind: 'refreshing', eligible: true, fresh: true, usedPct: hr.usedPct };
}

// A plan reading is fresh when the quota poll says it is not stale and its timestamp is inside the
// freshness window; a plan with windows but no timestamp (synthetic snapshots) is accepted unless stale.
function planFresh(p, now, freshMs) {
  if (p.stale === true) return false;
  if (!Number.isFinite(p.at)) return true;
  return (now - p.at) < freshMs;
}

function simpleSeatStatus(seat, opts) {
  const { now, freshMs, quota } = opts;
  const p = planOf(planView(quota), seat);
  if (!p) return { seat, kind: 'refreshing', eligible: false, fresh: false, why: 'no reading' };
  const hr = headroomOf(p.windows);
  const fresh = planFresh(p, now, freshMs);
  if (!fresh) {
    const why = p.error ? String(p.error) : p.stale === true ? 'stale reading' : freshWhy(p.at, freshMs);
    return { seat, kind: 'refreshing', eligible: false, fresh: false, why };
  }
  if (!hr.ok) return { seat, kind: 'refreshing', eligible: false, fresh: true, why: hr.why };
  return { seat, kind: 'refreshing', eligible: true, fresh: true, usedPct: hr.usedPct };
}

function opencodeSeatStatus(seat, opts) {
  const { config, now, freshMs, quota } = opts;
  const p = planOf(planView(quota), 'opencode');
  const limit = DEFAULT_OPENCODE_MONTH_LIMIT_PCT; // locked at 85%
  if (!p) return { seat, kind: 'refreshing', eligible: false, monthLimitPct: limit, why: 'no reading' };
  const fresh = planFresh(p, now, freshMs);
  const ws = Array.isArray(p.windows) ? p.windows : [];
  const month = ws.find((w) => w && /^month(ly)?$/i.test(String(w.name || '')));
  const monthPct = month && Number.isFinite(month.usedPercent) ? Math.round(month.usedPercent) : null;
  const base = { seat, kind: 'refreshing', eligible: false };
  if (monthPct !== null) base.monthPct = monthPct;
  base.monthLimitPct = limit;
  if (!fresh) {
    const why = p.error ? String(p.error) : p.stale === true ? 'stale reading' : freshWhy(p.at, freshMs);
    return { ...base, why };
  }
  if (monthPct === null) return { ...base, why: 'no month reading' };
  if (monthPct >= limit) return { ...base, why: `month usage ${monthPct}% is at or above ${limit}%` };
  // Shorter windows (5h/week/...) must also have headroom; an exhausted short window blocks the seat.
  const other = ws.find((w) => w && !/^month(ly)?$/i.test(String(w.name || '')) && w.unlimited !== true
    && Number.isFinite(w.usedPercent) && w.usedPercent >= LIMIT_PCT);
  if (other) return { ...base, why: `window ${other.name || 'short'} usage ${Math.round(other.usedPercent)}% is exhausted` };
  return { ...base, eligible: true };
}

function resolveBoost(holidayBoost, stateDir) {
  if (typeof holidayBoost === 'function') return normalizeHolidayBoost(holidayBoost());
  if (holidayBoost !== undefined) return normalizeHolidayBoost(holidayBoost);
  if (!stateDir) return null;
  return readHolidayBoostFile(join(stateDir, 'claude-accounts.json'));
}

function holidayFor({ config = {}, quota, claudeAccounts, stateDir, now = Date.now(), holidayBoost = undefined } = {}) {
  const boost = resolveBoost(holidayBoost !== undefined ? holidayBoost : config?.holidayBoost, stateDir);
  const usage = readDefaultUsage({ stateDir, quota, claudeAccounts, now, freshMs: HOLIDAY_BOOST_FRESH_MS });
  const baseDailyCap = Number.isInteger(config?.dailyCap) ? config.dailyCap : DEFAULT_DAILY_CAP;
  return holidayStatus({ boost, usage, now, baseDailyCap });
}

function defaultSeatStatus(holiday) {
  const used = [holiday.weekPct, holiday.fiveHourPct].filter((n) => Number.isFinite(n));
  const row = {
    seat: 'claude:default',
    kind: 'refreshing',
    eligible: holiday.defaultEligible === true,
    fresh: holiday.fresh === true,
    weekPct: holiday.weekPct,
    fiveHourPct: holiday.fiveHourPct,
  };
  if (used.length) row.usedPct = Math.round(Math.max(...used));
  if (!row.eligible && holiday.reason) row.why = holiday.reason;
  return row;
}

export function refreshingSeats({ config = {}, quota, claudeAccounts, stateDir, now = Date.now(), claudeSeatReader = null, holidayBoost = undefined, holiday = null, aiGatewayCredit = null } = {}) {
  const freshMs = DEFAULT_CLAUDE_FRESH_MS; // locked at 15 min
  const opts = { config, now, freshMs, quota, claudeAccounts, stateDir };
  const hol = holiday || holidayFor({ config, quota, claudeAccounts, stateDir, now, holidayBoost });
  const normal = FILL_ORDER.map((seat) => {
    if (seat.startsWith('claude:')) {
      if (typeof claudeSeatReader === 'function') {
        const custom = claudeSeatReader(seat.slice('claude:'.length), opts);
        if (custom && typeof custom === 'object') return { seat, kind: 'refreshing', ...custom };
      }
      return claudeSeatStatus(seat, opts);
    }
    if (seat === 'opencode-go') return opencodeSeatStatus(seat, opts);
    return simpleSeatStatus(seat, opts);
  });
  // The prepaid AI Gateway seat goes first while its pass has usable credit; ineligible rows stay visible
  // in the fill order (with why) so the Discovery page can show why it is skipped. Unconfigured: no row.
  const gateway = aiGatewayStatus(aiGatewayCredit, { now });
  const head = gateway ? [gateway] : [];
  // Only while the configured holiday boost is active (now < until) is the default account ranked
  // first at all; expired or unconfigured keeps the normal order with default never used.
  return hol.active ? [...head, defaultSeatStatus(hol), ...normal] : [...head, ...normal];
}

// Discovery pool usage counted from proposals that reserve or consumed budget: queued (held for the
// owner's decision, always counted until decided), approved and handed off (counted while inside the
// activity window, so old runs do not block the cap forever after quota windows reset). Boss-review/
// held/rejected proposals reserve nothing.
export function consumedPoolPct(proposals, now = Date.now()) {
  const sum = (Array.isArray(proposals) ? proposals : [])
    .filter((p) => {
      if (!p) return false;
      if (p.status === 'queued') return true;
      if (p.status !== 'approved' && p.status !== 'handed_off') return false;
      const at = Date.parse(p.decision?.at || p.promotedAt || p.updatedAt || p.createdAt || '');
      return !Number.isFinite(at) || (now - at) < POOL_ACTIVITY_WINDOW_MS;
    })
    .reduce((acc, p) => acc + (Number.isFinite(p.poolPct) ? p.poolPct : (Number.isFinite(p.estimate?.poolPct) ? p.estimate.poolPct : 0)), 0);
  return round2(sum);
}

// Stage 5 of the gate. Returns {ok:true, seat, seatLabel, poolPct, usd:0, seats} on pass, or
// {ok:false, stage:5, code, error} on fail. `estimate.seat` is only a hint: the server picks the
// seat strictly by fill order; any metered or owner-reserved seat request is rejected outright.
export function checkBudget({ config = {}, quota, claudeAccounts, stateDir, now = Date.now(), estimate = {}, usedPct = 0, claudeSeatReader = null, holidayBoost = undefined, aiGatewayCredit = null } = {}) {
  const capPct = Number.isFinite(config.capPct) ? config.capPct : 15;
  const requested = typeof estimate?.seat === 'string' && estimate.seat.trim() ? estimate.seat.trim() : null;
  const usd = Number.isFinite(estimate?.usd) ? estimate.usd : 0;
  const fail = (code, error) => ({ ok: false, stage: 5, code, error });
  const holiday = holidayFor({ config, quota, claudeAccounts, stateDir, now, holidayBoost });
  if (requested && isMeteredSeat(requested)) {
    return fail('BUDGET_EXCEEDED', `seat ${requested} is metered; Discovery uses subscription seats only (${FILL_ORDER.join(', ')})`);
  }
  if (requested && isReservedSeat(requested)) {
    const isDefault = String(requested).trim().toLowerCase() === 'claude:default';
    if (!(isDefault && holiday.active && holiday.defaultEligible === true)) {
      const why = isDefault && holiday.active && holiday.reason ? ` (${holiday.reason})` : '';
      return fail('BUDGET_EXCEEDED', `seat ${requested} is reserved for the owner and never used by Discovery${why}`);
    }
  }
  if (usd > 0) {
    return fail('BUDGET_EXCEEDED', 'metered USD spend is not allowed; Discovery uses subscription seats only');
  }
  const poolPct = Number.isFinite(estimate?.poolPct) ? estimate.poolPct : 0;
  if (!(poolPct > 0)) {
    return fail('BUDGET_EXCEEDED', 'estimate.poolPct must be greater than 0 to reserve pool budget');
  }
  const seats = refreshingSeats({ config, quota, claudeAccounts, stateDir, now, claudeSeatReader, holidayBoost, holiday, aiGatewayCredit });
  const eligible = seats.filter((s) => s.eligible);
  if (!eligible.length) {
    const why = seats.map((s) => `${s.seat}: ${s.why || 'unavailable'}`).join('; ');
    return fail('POOL_EXHAUSTED', `no eligible subscription seat in fill order (${why})`);
  }
  const used = Number.isFinite(usedPct) ? usedPct : 0;
  if (round2(used + poolPct) > capPct) {
    return fail('BUDGET_EXCEEDED', `estimate would push Discovery over its ${capPct}% pool cap (${used}% used + ${poolPct}% > ${capPct}%)`);
  }
  const pick = eligible[0];
  return { ok: true, seat: pick.seat, seatLabel: seatLabel(pick.seat), poolPct, usd: 0, seats };
}

// GET /api/discovery/budget body (without the ok wrapper). Subscription seats only: no metered seats,
// no metered spend guard, no USD cap.
export function budgetView({ config = {}, quota, claudeAccounts, stateDir, now = Date.now(), usedPct = 0, claudeSeatReader = null, holidayBoost = undefined, aiGatewayCredit = null } = {}) {
  const capPct = Number.isFinite(config.capPct) ? config.capPct : 15;
  const used = round2(Number.isFinite(usedPct) ? usedPct : 0);
  const holiday = holidayFor({ config, quota, claudeAccounts, stateDir, now, holidayBoost });
  const seats = refreshingSeats({ config, quota, claudeAccounts, stateDir, now, claudeSeatReader, holidayBoost, holiday, aiGatewayCredit });
  const next = seats.find((s) => s.eligible);
  const gateway = seats.find((s) => s.seat === AI_GATEWAY_SEAT) || null;
  return {
    capPct,
    capRangePct: [...CAP_RANGE_PCT],
    pool: { usedPct: used, remainingPct: Math.max(0, round2(capPct - used)), basis: POOL_BASIS },
    fillOrder: seats,
    aiGateway: gateway,
    reservedForOwner: [...RESERVED_FOR_OWNER],
    nextSeat: next ? next.seat : null,
    dailyCap: holiday.effectiveDailyCap,
    effectiveDailyCap: holiday.effectiveDailyCap,
    holidayBoost: holiday,
  };
}
