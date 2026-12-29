// The manager moves to another Claude account (owner 2026-11-26). It is never parked like a worker (claudeLimitTick): its state is
// in files, so it is restarted fresh through scripts/manager-fresh.sh, on a usage-limit stop, or while idle on an account at the
// exhaustion threshold. No account free: the owner is alerted with the next reset, and the move happens by itself once one frees up.
import { hasLogin, nextReset, DEFAULT_ID } from './claude-accounts.js';

export const RETRY_MS = 10 * 60e3;        // after a restart (done or failed): time for the new pane to show up
export const BUSY_RETRY_MS = 60e3;        // manager-fresh found it not idle (exit 3, nothing touched)
const NOT_IDLE_EXIT = 3;
const IDLE = ['done', 'idle', 'waiting'];

export const parisTime = (ms) => (ms ? `${new Date(ms).toLocaleString('en-GB', { timeZone: 'Europe/Paris', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })} Paris` : 'unknown');

// What a manager-fresh.sh run came to: its exit code, and the last line it printed (a script that gives up says why there).
export const restartResult = (err, stdout) => ({ code: err ? (Number.isInteger(err.code) ? err.code : 1) : 0,
  reason: String(stdout || '').trim().split('\n').pop().trim().slice(0, 300) });

// restart(session, env) -> restartResult() of manager-fresh.sh. alert(key, {title, body}). record(event) = manager event / feed line.
export function createManagerRotation({ accounts, restart, alert, record = async () => {}, refresh = () => accounts.refresh(), loggedIn = hasLogin, now = Date.now, log = console.error }) {
  const marked = new Map();     // session -> account whose stop on screen is already marked
  const nextTry = new Map();    // session -> ms
  const running = new Map();    // session -> the restart in flight
  const told = new Map();       // session -> the "no account" alert already sent
  const toldHeld = new Set();   // sessions already reported as held on their limit

  // One poll of one manager pane. row: its board status; limitStop: the pane shows a usage-limit stop.
  async function tick(session, row, { limitStop = false, paused = false } = {}) {
    if (!limitStop) marked.delete(session);
    if (running.has(session)) return { action: 'running' };
    const from = row.claudeAccount;
    if (!from) return { action: 'none' };   // no claude process: manager-watch.sh relaunches a dead manager
    if (limitStop && marked.get(session) !== from) {
      marked.set(session, from);
      await accounts.markExhausted(from, { reason: `usage limit stop in ${session}`, confirmed: true, observedAt: row.lastActivity });
      await refresh();
    } else if (limitStop) await refresh();   // a waiting manager must see its refill without waiting for the periodic quota poll
    const view = accounts.view();
    const of = (id) => view.accounts.find((a) => a.id === id);
    if (!limitStop && !of(from)?.exhausted) { told.delete(session); toldHeld.delete(session); return { action: 'none' }; }
    if (!limitStop && !(IDLE.includes(row.state) && !row.stall?.draft)) return { action: 'busy' };
    const label = (id) => of(id)?.label || id;
    const holiday = view.holidayBoost;
    const boostOn = holiday?.active === true;
    const reserved = view.reserveForOwner || [];
    const allowed = (a) => {
      if (boostOn && a.id === DEFAULT_ID) return holiday.defaultEligible === true;
      return !reserved.includes(a.id);
    };
    const ordered = boostOn && holiday.defaultEligible === true
      ? [...view.accounts.filter((a) => a.id === DEFAULT_ID), ...view.accounts.filter((a) => a.id !== DEFAULT_ID)]
      : view.accounts;
    const to = ordered.find((a) => allowed(a) && !a.exhausted && loggedIn(a))?.id || null;   // the stopped one counts again once its window reset
    const off = paused ? 'the manager is paused' : !view.autoSwapSessions ? 'automatic switch is off' : null;
    if (!to || off) {
      const reset = nextReset(view.accounts.filter(allowed), now());
      const key = off || `none:${reset}`;
      if (told.get(session) !== key) {
        told.set(session, key);
        await alert(`claude-account:manager-stuck:${session}`, to
          ? { title: `${session} is ${limitStop ? 'stopped on' : 'at'} the ${label(from)} limit, not switched`, body: `${off}. ${label(to)} has headroom.` }
          : { title: `Every Claude account is used up: ${session} waits`, body: `Next reset: ${parisTime(reset)}. ${session} restarts by itself then.` });
      }
      return { action: to ? 'off' : 'no-account', reset };
    }
    told.delete(session);
    if (now() < (nextTry.get(session) || 0)) return { action: 'cooldown' };
    const why = `${label(from)} ${limitStop ? 'hit its usage limit' : `is used up (${of(from).why})`}`;
    const env = { MANAGER_FRESH_SESSION: session, MANAGER_FRESH_ACCOUNT: to, MANAGER_FRESH_WAIT_TRIES: '1', MANAGER_FRESH_REASON: `Claude account switch to ${to}: ${from} is at its limit`, MANAGER_FRESH_LIMIT: limitStop ? '1' : '' };
    // Not awaited: the script takes up to a minute and calls this server back.
    const job = (async () => {
      let code = 1, reason = '';
      try { ({ code, reason = '' } = await restart(session, env)); } catch (e) { log('[manager-rotation]', e.message); }
      nextTry.set(session, now() + (code === NOT_IDLE_EXIT ? BUSY_RETRY_MS : RETRY_MS));
      if (code === 0) {
        toldHeld.delete(session);
        await record({ key: `health:claude-account-swap:${session}`, kind: 'health', title: `${session} restarted on ${label(to)}`, body: `${why}; fresh session on ${label(to)} (${to === DEFAULT_ID ? 'default' : to})` });
      } else if (code === NOT_IDLE_EXIT && limitStop && !toldHeld.has(session)) {
        // a stopped manager that cannot get /exit would stay down unnoticed: it never clears a person's text by itself
        toldHeld.add(session);
        await alert(`claude-account:manager-held:${session}`, { title: `${session} is stopped on its limit and not restarted yet`, body: `The restart script says: ${reason || 'no reason printed (see the dashboard log)'}. The restart on ${label(to)} is retried every ${BUSY_RETRY_MS / 60e3} min.` });
      } else if (code !== NOT_IDLE_EXIT) {
        await alert(`claude-account:manager-failed:${session}`, { title: `${session}: switch to ${label(to)} failed`, body: `${why}; manager-fresh.sh exit ${code}. Retried in ${RETRY_MS / 60e3} min.` });
      }
      return code;
    })().catch((e) => log('[manager-rotation]', e.message)).finally(() => running.delete(session));
    running.set(session, job);
    return { action: 'restart', to, job };
  }
  return { tick };
}
