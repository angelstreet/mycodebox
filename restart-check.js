// Live check after a self-deploy (token audit 2026-11-28): the lane says "deployed live ... restart scheduled" before the restart
// runs, and nothing looked afterwards. Two usage/ fixes were merged and "deployed" yet ran nowhere for hours: the usage tailer is
// its own unit and was never restarted. This checks each self-deploy once its safe-restart waiter has exited: every unit that runs
// the changed code (ghosty-sessions always, ghosty-usage when the tailer's paths changed) must have started after the restart
// was scheduled. A unit still on old code, or a failed restart, becomes ONE high manager item per request. A unit that is not
// installed here is skipped (not a failure). A waiter that gave up is first retried (`retry`); the item is raised when that stops. State: <stateDir>/integration/restart-check.json { <id>: { at, ok } } (pruned).
import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { WRITER_PATHS } from './usage/code-version.js';

export const FILE_NAME = 'restart-check.json';
export const MAX_AGE_MS = 24 * 3600e3;   // older self-deploys are never checked (and their state entries are pruned)

const touches = (paths, list) => paths.some((p) => list.some((w) => (w.endsWith('/') ? p.startsWith(w) : p === w)));
// Pure: the units a merge must have restarted.
export const DRILL_FILE = 'LIVE_CHECK_DRILL';

export function unitsFor(changed) {
  const u = ['ghosty-sessions'];
  if (touches(changed || [], WRITER_PATHS)) u.push('ghosty-usage');
  return u;
}

// Pure: exitCode = the waiter's exit (number) ; starts = { unit: ms | null (not installed) } ; restartAt = ms.
// -> { ok, units: [{ unit, startedAt, ok }], reason }
// live = { running, expected, contains: true | false | null } (Harness v2 step 2): the commit this process started on must contain the
// merged one; null = not known (never a failure). A later merge running is fine: it contains this one.
// drill = the merged commit added LIVE_CHECK_DRILL at the repo root: this one check fails on purpose (a drill of the failed-check path).
export function verdict({ exitCode, starts, restartAt, live = null, drill = false }) {
  const units = Object.entries(starts).map(([unit, t]) => ({ unit, startedAt: Number.isFinite(t) ? new Date(t).toISOString() : null, ok: Number.isFinite(t) ? t > restartAt : null }));
  const stale = units.filter((u) => u.ok === false).map((u) => u.unit);
  const notLive = live?.contains === false ? `runs ${String(live.running || 'unknown').slice(0, 12)}, which does not contain the merged ${String(live.expected || '').slice(0, 12)}` : '';
  if (exitCode !== 0) return { ok: false, units, reason: `safe-restart exited ${exitCode}${stale.length ? `; still on old code: ${stale.join(', ')}` : ''}` };
  if (stale.length) return { ok: false, units, ...(live ? { live } : {}), reason: `still on old code: ${stale.join(', ')} (started before the restart was scheduled)` };
  if (notLive) return { ok: false, units, live, reason: notLive };
  if (drill) return { ok: false, units, ...(live ? { live } : {}), drill: true, reason: 'drill: LIVE_CHECK_DRILL was added by the merged commit (the check fails on purpose)' };
  return { ok: true, units, ...(live ? { live } : {}), reason: '' };
}

// listDeployed() -> lane.list({ state: 'deployed' }) ; getReq(id) -> lane.get(id) ; changedPaths(live, from, to) -> [paths] ;
// unitStartMs(unit) -> ms | null ; readExit(file) -> { code, at } | number | null (null = waiter still running / no file; at = the
// exit file's mtime). startedAt = this process start (ms): a waiter that exited before it ran its restart unwatched, so the
// request is never logged live: `ok: null, unwatched: true` and no item, unless a required unit is still older than the
// scheduled restart (`ok: false, unwatched: true`, the usual item, no retry).
export function createRestartCheck({ stateDir, listDeployed, getReq = () => null, changedPaths, unitStartMs, readExit, managerItem = () => {},
  startedAt = null, retry = null, runningCommit = () => null, contains = async () => null, hasFile = async () => false, onResult = () => {}, now = Date.now, fs = fsp, log = console } = {}) {
  const file = join(stateDir, 'integration', FILE_NAME);
  let done = null, busy = false;
  async function load() { try { const j = JSON.parse(await fs.readFile(file, 'utf8')); done = j && typeof j === 'object' ? j : {}; } catch { done = {}; } }
  async function tick() {
    if (busy) return [];
    busy = true;
    const out = [];
    try {
      if (!done) await load();
      const t = now();
      for (const r of (await listDeployed()) || []) {
        const sd = r?.selfDeploy, at = Date.parse(sd?.restartAt);
        if (!sd || done[r.id] || !Number.isFinite(at) || t - at > MAX_AGE_MS) continue;
        if (sd.restart !== 'scheduled' && sd.restart !== 'coalesced') continue;
        const exitFile = sd.restart === 'scheduled' ? sd.exit : getReq(sd.restartWaiter)?.selfDeploy?.exit;
        const ex = exitFile ? await readExit(exitFile) : null;
        const exitCode = ex !== null && typeof ex === 'object' ? ex.code : ex, exitAt = ex !== null && typeof ex === 'object' ? ex.at : null;
        if (!Number.isInteger(exitCode)) continue;                         // the waiter has not finished: look again next tick
        let changed = [];
        try { changed = await changedPaths(sd.live, sd.prevSha, sd.expectedSha || sd.newSha); } catch { /* unknown: the base units only */ }
        const starts = {};
        for (const u of unitsFor(changed)) { try { starts[u] = await unitStartMs(u); } catch { starts[u] = null; } }
        const expected = sd.expectedSha || sd.newSha || null, running = runningCommit();
        let live = null;
        if (expected && running) { let c = null; try { c = running === expected ? true : await contains(sd.live, running, expected); } catch { c = null; } live = { running, expected, contains: c }; }
        // the drill: only a deploy whose own diff touches the file, and only while the merged tree holds it (its removal is the fix)
        let drill = false;
        if (expected && changed.includes(DRILL_FILE)) { try { drill = !!(await hasFile(sd.live, expected, DRILL_FILE)); } catch { drill = false; } }
        // finished before this process: not watched, never judged live. A unit still on old code is a fact now, though (a later
        // dashboard restart does not restart ghosty-usage), so that alone is a failure; the exit code, commit and drill are not judged.
        const unwatched = Number.isFinite(startedAt) && Number.isFinite(exitAt) && exitAt < startedAt;
        let v = verdict({ exitCode, starts, restartAt: at, live, drill });
        if (unwatched) {
          const stale = v.units.filter((u) => u.ok === false).map((u) => u.unit);
          if (!stale.length) {
            done[r.id] = { at: t, ok: null, unwatched: true };
            out.push({ id: r.id, ok: null, unwatched: true, units: v.units, reason: 'restart finished before this check started' });
            continue;
          }
          v = { ok: false, unwatched: true, units: v.units, reason: `still on old code: ${stale.join(', ')} (started before the restart was scheduled; restart not watched)` };
        }
        // a waiter that gave up and left a unit on old code is launched again (lane retryRestart: guarded, capped); judged again when it exits
        if (retry && !unwatched && exitCode !== 0 && v.units.some((u) => u.ok === false)) {
          let again; try { again = await retry(r.id); } catch (e) { again = { retried: false, reason: `retry failed: ${e.message}` }; }
          if (again?.wait) continue;
          if (again?.retried) {
            out.push({ id: r.id, ...v, retried: again.attempt ?? again.coalesced });
            log.log?.('[restart-check] retry', r.id, again.attempt ?? `joined ${again.coalesced}`);
            continue;
          }
          if (again?.reason) v.reason = `${v.reason}; not retried: ${again.reason}`;
        }
        done[r.id] = { at: t, ok: v.ok, ...(unwatched ? { unwatched: true } : {}) };
        out.push({ id: r.id, ...v });
        try { onResult(r, v); } catch (e) { log.error?.('[restart-check] onResult', e.message); }
        if (!v.ok) {
          try {
            await managerItem({ key: `integration:${r.id}:not-live`, priority: 'high', url: '/?integration=1',
              title: `Integration ${r.id}: merged but not live (${v.reason})`.slice(0, 200),
              body: `${String(sd.newSha || '').slice(0, 12)} merged and pulled, but ${v.reason}. ${v.units.map((u) => `${u.unit} started ${u.startedAt || 'n/a'}`).join('; ')}; restart scheduled ${sd.restartAt}. Fix: scripts/safe-restart.sh; log ${exitFile.replace(/\.exit$/, '.log')}`.slice(0, 300) });
          } catch (e) { log.error?.('[restart-check] manager item', e.message); }
        } else log.log?.('[restart-check] live', r.id, v.units.map((u) => u.unit).join(','));
      }
      for (const [id, e] of Object.entries(done)) if (!Number.isFinite(e?.at) || t - e.at > 2 * MAX_AGE_MS) delete done[id];
      if (out.length) { await fs.mkdir(join(stateDir, 'integration'), { recursive: true }); await fs.writeFile(file, JSON.stringify(done)); }
    } catch (e) { log.error?.('[restart-check]', e.message); }
    finally { busy = false; }
    return out;
  }
  return { tick };
}
