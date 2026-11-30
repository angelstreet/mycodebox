// Hold new codebox session starts while the box is full (manager 2026-11-28). Nothing is closed: a held start waits
// (scripts/cbsession polls GET /api/session-cap) and goes as soon as the box has room.
//
// The default comes from load data (184 health reports over the 157 h to 2026-11-28, load5 on 6 cores against the sessions
// that spent tokens in the same 5 min): 6-8 working sessions -> median load 9.5 (p90 15.7); 9-11 -> 12.9 (p90 28.5);
// 12-14 -> 13.5 (p90 35). So at most 8 working sessions, and no new start while load5 >= 3 per core whatever the count.
// manager.json `sessionCap`: { "max": 8, "loadPerCore": 3 } or "off".

export const DEFAULT_SESSION_CAP = Object.freeze({ max: 8, loadPerCore: 3 });

const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : d);

// -> { max, loadPerCore } | null (off)
export function sessionCapConfig(raw) {
  if (raw === 'off' || raw === false || raw?.mode === 'off') return null;
  return { max: Math.round(num(raw?.max, 1, 60, DEFAULT_SESSION_CAP.max)), loadPerCore: num(raw?.loadPerCore, 0.5, 20, DEFAULT_SESSION_CAP.loadPerCore) };
}

// { working, load5, cores, cfg } -> { held, reasons, ... } (cfg null = off: never held)
export function capState({ working, load5, cores, cfg }) {
  const base = { working, load5: Math.round(load5 * 100) / 100, cores };
  if (!cfg) return { held: false, off: true, reasons: [], ...base };
  const reasons = [];
  if (working >= cfg.max) reasons.push(`${working} sessions working (cap ${cfg.max})`);
  if (cores > 0 && load5 >= cfg.loadPerCore * cores) reasons.push(`load ${load5.toFixed(1)} on ${cores} cores (cap ${cfg.loadPerCore} per core)`);
  return { held: reasons.length > 0, reasons, max: cfg.max, loadPerCore: cfg.loadPerCore, ...base };
}

// The sessions that count: local ones (no "mac:" / "cloud:" style prefix), not the manager, working now.
export function countWorking(status, { managers = [], working = () => false } = {}) {
  let n = 0;
  for (const [name, st] of Object.entries(status || {})) {
    if (name.includes(':') || managers.includes(name)) continue;
    if (st?.state === 'working' || working(name)) n++;
  }
  return n;
}

// How long a server-side `cbsession` start may run (manager 2026-11-30): cbsession waits for a slot up to CBSESSION_CAP_WAIT s
// (default 3600) before it starts, so a fixed 180 s exec timeout killed testers on a full host. The start's own 180 s come on top.
export function cbsessionStartTimeoutMs(env = process.env) {
  const base = 180_000;
  if (String(env.CBSESSION_CAP || '').toLowerCase() === 'off') return base;
  const w = Number(env.CBSESSION_CAP_WAIT);
  return base + (Number.isFinite(w) && w >= 0 ? w : 3600) * 1000;
}
