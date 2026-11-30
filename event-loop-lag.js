// Event-loop lag recorder (manager 2026-11-20): on 2026-11-20 the page's own API calls stayed pending for 15 s while curl answered in 4 ms,
// and nothing recorded whether the server loop stalled. A timer that should fire every `intervalMs` reports how late it was; the worst
// lags are kept in a small list with their timestamps (GET /api/health -> eventLoop), and every lag of `spikeMs` or more is one journal line.
// Each such line also says what the main thread did in that time (bug-1c1220ef: 3-7 s freezes left no trace of their cause): userMs its own
// code and GC, sysMs kernel work (starting processes, page faults), cpuWaitMs ready but waiting for a core; what is left of the lag was
// blocked (disk, a synchronous call, a lock). The times cover the lag plus the interval before it.
import { readFileSync } from 'node:fs';

export const INTERVAL_MS = 100;
export const SPIKE_MS = 500;
export const KEEP = 20;

// Counters of the calling thread (Linux). -> { userMs, sysMs, cpuWaitMs, majorFaults } since it started, or null where /proc has none.
export function threadTimes(read = (f) => readFileSync(f, 'utf8')) {
  try {
    const stat = read('/proc/thread-self/stat');
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');   // the name may hold spaces; f[0] is field 3
    const waitNs = Number(read('/proc/thread-self/schedstat').split(' ')[1]);
    const t = { userMs: Number(f[11]) * 10, sysMs: Number(f[12]) * 10, cpuWaitMs: waitNs / 1e6, majorFaults: Number(f[9]) };   // 100 clock ticks a second
    return Object.values(t).every(Number.isFinite) ? t : null;
  } catch { return null; }
}

export function createLagMonitor({ intervalMs = INTERVAL_MS, spikeMs = SPIKE_MS, keep = KEEP, now = Date.now, onSpike = () => {}, setTimer = setInterval, clearTimer = clearInterval, sample = () => null } = {}) {
  let last = now(), before = sample(), timer = null, worst = [], total = 0;
  const tick = () => {
    const t = now(), lag = Math.max(0, t - last - intervalMs);
    last = t;
    const was = before; before = sample();
    if (lag < 50) return lag;   // timer jitter, not a stall
    total += 1;
    const rec = { at: new Date(t).toISOString(), lagMs: Math.round(lag) };
    if (lag >= spikeMs && was && before) for (const k of Object.keys(before)) rec[k] = Math.max(0, Math.round(before[k] - was[k]));
    worst.push(rec); worst.sort((a, b) => b.lagMs - a.lagMs); if (worst.length > keep) worst.length = keep;
    if (lag >= spikeMs) { try { onSpike(rec); } catch { /* the journal must never break the loop */ } }
    return lag;
  };
  return {
    tick,
    start() { if (!timer) { last = now(); before = sample(); timer = setTimer(tick, intervalMs); timer.unref?.(); } },
    stop() { if (timer) { clearTimer(timer); timer = null; } },
    snapshot() { return { intervalMs, spikeMs, stalls: total, worst: worst.map((w) => ({ ...w })) }; },
  };
}
