// Hold a bot's local session start while the box is full. Nothing is closed: a held start waits (scripts/cbsession polls
// GET /api/session-cap, the dashboard's create route waits in-process) and goes as soon as the box has room.
//
// Owner 2026-12-30: at most 4 local working sessions, and no new start while the 5-minute load is 6 or more (6 cores;
// absolute, not per core). The wait has no end: it never starts anyway. The owner's own starts are exempt (they still
// count as working sessions). manager.json `sessionCap`: { "max": 4, "load": 6 } or "off"; env GHOSTY_SESSION_CAP_MAX,
// GHOSTY_SESSION_CAP_LOAD and GHOSTY_SESSION_CAP=off win over the file.

export const DEFAULT_SESSION_CAP = Object.freeze({ max: 4, load: 6 });
export const CLAIM_TTL_MS = 120_000;
export const CAP_POLL_MS = 30_000;
const DAY_MS = 86_400_000;

const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : d);

// -> { max, load } | null (off)
export function sessionCapConfig(raw, env = {}) {
  if (env.GHOSTY_SESSION_CAP === 'off' || raw === 'off' || raw === false || raw?.mode === 'off') return null;
  const max = num(env.GHOSTY_SESSION_CAP_MAX, 1, 60, num(raw?.max, 1, 60, DEFAULT_SESSION_CAP.max));
  const load = num(env.GHOSTY_SESSION_CAP_LOAD, 0.5, 500, num(raw?.load, 0.5, 500, DEFAULT_SESSION_CAP.load));
  return { max: Math.round(max), load };
}

// { working, load5, cfg } -> { held, reasons, ... } (cfg null = off: never held)
export function capState({ working, load5, cfg }) {
  const base = { working, load5: Math.round(load5 * 100) / 100 };
  if (!cfg) return { held: false, off: true, reasons: [], ...base };
  const reasons = [];
  if (working >= cfg.max) reasons.push(`${working} sessions working (cap ${cfg.max})`);
  if (load5 >= cfg.load) reasons.push(`load ${load5.toFixed(1)} (cap ${cfg.load})`);
  return { held: reasons.length > 0, reasons, max: cfg.max, load: cfg.load, ...base };
}

// The sessions that count: local ones (no "mac:" / "cloud:" style prefix), not the manager, working now.
export function workingNames(status, { managers = [], working = () => false } = {}) {
  return Object.entries(status || {})
    .filter(([name, st]) => !name.includes(':') && !managers.includes(name) && (st?.state === 'working' || working(name)))
    .map(([name]) => name);
}
export const countWorking = (status, opts) => workingNames(status, opts).length;

// A start let through takes a while to show as working: it holds its slot meanwhile, so waiting starts do not all go at once.
export function createStartSlots({ ttlMs = CLAIM_TTL_MS, now = Date.now } = {}) {
  const claims = new Map();   // name -> expiry
  const pending = (working = []) => {
    for (const [n, until] of claims) if (until <= now() || working.includes(n)) claims.delete(n);
    return claims.size;
  };
  return { pending, claim: (name) => { if (name) claims.set(name, now() + ttlMs); }, release: (name) => claims.delete(name) };
}

// Waits until `check()` says not held. -> true, or false when `aborted()` (the caller went away: start nothing).
export async function waitForRoom({ check, aborted = () => false, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = CAP_POLL_MS }) {
  for (;;) {
    if (aborted()) return false;
    if (!check().held) return true;
    await sleep(pollMs);
  }
}

// How long a server-side `cbsession` start may run: it may wait for a slot, so a day on top of the start's own 180 s
// (the bound only reaps a hung process; a killed wait starts nothing).
export function cbsessionStartTimeoutMs(env = process.env) {
  const base = 180_000;
  return String(env.CBSESSION_CAP || '').toLowerCase() === 'off' ? base : base + DAY_MS;
}
