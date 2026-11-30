// Stops routed to a session's starter that are not answered yet (owner 2026-11-30, follow-up to manager-owned.js routeOf).
// A stop typed into the starter's pane is typed once and never pushed, so it must not get lost: no answer within the time out, a failed
// delivery or a starter that is gone sends it on to today's route (the manager for a chain it started, else the owner), once. The record
// is a state file, so a dashboard restart neither types the same ask again nor restarts its clock.
// <state>/starter-pending.json: { "<child>": { starter, sig, at, failed?, fellBack?: { at, why } } }
import { readFileSync, writeFileSync, renameSync } from 'node:fs';

export const STARTER_PENDING_FILE = 'starter-pending.json';
export const STARTER_TIMEOUT_MS = 30 * 60_000;

export function createStarterPending({ file, now = Date.now, timeoutMs = () => STARTER_TIMEOUT_MS } = {}) {
  let rows = {};
  try { rows = JSON.parse(readFileSync(file, 'utf8')) || {}; } catch { rows = {}; }
  const save = () => { try { writeFileSync(`${file}.tmp`, JSON.stringify(rows)); renameSync(`${file}.tmp`, file); } catch (e) { console.error('[starter-pending]', e.message); } };
  const limit = () => { const t = typeof timeoutMs === 'function' ? timeoutMs() : timeoutMs; return Number.isFinite(t) && t >= 0 ? t : STARTER_TIMEOUT_MS; };
  return {
    // An ask for `child` is about to be typed into `starter`'s pane. fresh: false when that same ask is already pending (typed before a restart):
    // do not type it again, its clock keeps running. A new question starts a new record.
    note(child, starter, sig) {
      const r = rows[child];
      if (r && !r.fellBack && r.starter === starter && r.sig === sig) return { fresh: false };
      if (r?.fellBack && r.sig === sig) return { fresh: false };   // already on today's route: never back to the starter for the same ask
      rows[child] = { starter, sig, at: now() }; save();
      return { fresh: true };
    },
    failed(child) { if (rows[child] && !rows[child].fellBack) { rows[child].failed = true; save(); } },
    // The child moved on (it works again, was answered, or is gone): nothing is pending for it any more.
    clear(child) { if (rows[child]) { delete rows[child]; save(); } },
    fellBack: (child) => !!rows[child]?.fellBack,
    // Records that are due for today's route: the delivery failed, the starter is gone, or nobody answered within the time out.
    due({ live = () => true } = {}) {
      const out = [], t = now(), lim = limit();
      for (const [child, r] of Object.entries(rows)) {
        if (r.fellBack) continue;
        const why = r.failed ? 'delivery to the starter failed' : !live(r.starter) ? 'the starter is gone'
          : t - r.at >= lim ? `the starter did not answer within ${Math.round(lim / 60_000)} min` : null;
        if (why) out.push({ child, starter: r.starter, why });
      }
      return out;
    },
    markFellBack(child, why) { if (rows[child] && !rows[child].fellBack) { rows[child].fellBack = { at: now(), why }; save(); return true; } return false; },
    list: () => JSON.parse(JSON.stringify(rows)),
  };
}
