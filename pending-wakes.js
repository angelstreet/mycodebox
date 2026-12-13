// Pending wakes (2026-11-02). A wake for a session (an integration result, a lease ticket grant) used to be typed only if the session was stopped
// at that very moment; otherwise it was dropped ("session not stopped" / "session not listed") and the session sat idle until the owner came back
// (kpi-provider-page, 2026-11-01: int-1a198cdf2b550daea ended 20:57:25 -> "session not listed" -> never told; 98 min idle).
// Now such a wake is KEPT per target session, in memory and in <stateDir>/pending-wakes.json (a restart does not lose it), and
//  - is delivered the next time the session stops (server.js calls onStop() on the reporter's turn.end event: no poller),
//  - or, when the session never stops, by a timer armed per wake (no loop): after timeoutMs, and once more after another timeoutMs; then it is dropped,
//  - exactly once per key (`integration:<id>:<state>`, `granted:<ticket>`): a delivered or dropped key is remembered (bounded) and refused by add(),
//  - and is cleared as soon as it is delivered or the session is gone (forget(), or exists() false at an attempt).
// deps: canSend(session) -> bool (stopped on a finished turn, nothing typed), canForce(session) -> bool (the timeout path: nothing typed, no menu),
//       exists(session) -> bool, send(session, text, by) -> Promise, log(record). All may be async.
//       parked(session) -> bool: the session is parked (parking.js: agent exited, tmux removed, `claude --resume` later). A wake for it is
//       held, not ended as session_gone, with no timer and no attempt counted; resumed(session) arms it again (2026-12-13: a lane return
//       for a parked session was dropped and never typed after the resume).
//       canSoon(session) -> bool: idle at its prompt right now (not working, nothing typed, no menu). The sweep types a wake kept for soonMs
//       into such a session (2026-11-30, starter-route: stopped on its waiting turn, read "not stopped" by canSend for the whole 5 min, so its
//       integration result came only with the timeout). whyNot(session) -> short text, logged once per wake when the sweep holds it back.
//       refresh(wake) -> text: the text as it should read now, asked right before typing (suggestion 5, 2026-11-30: a wake kept across a
//       restart said "has NOT loaded the merged code" while the dashboard already ran it). Fails or returns nothing: the kept text.
//       drop(wake) -> reason or null, asked right before a kept wake is typed: a reason ends the wake as dropped (2026-12-03, owner: a lane
//       result is never typed into a session that ended on STATUS: done in the meantime).
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
export const MAX_ATTEMPTS = 2;          // the timeout delivery: at N s, and once more at 2N s
export const DONE_KEEP = 2000;
const BOOT_DELAY_MS = 5000;             // after a restart nothing fires sooner than this: sessions are listed again by then

export function createPendingWakes({ file = null, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, timeoutMs = DEFAULT_TIMEOUT_MS,
  canSend = () => false, canForce = () => false, canSoon = () => false, soonMs = 60_000, whyNot = () => '', exists = () => true, parked = () => false, send = async () => {}, refresh = async (e) => e.text, log = () => {},
  drop = async () => null } = {}) {
  let pending = [];     // { session, key, text, by, at, due, attempts }
  let done = [];        // keys delivered or dropped, newest last
  const timers = new Map();   // key -> timer
  const busy = new Set();     // keys being sent right now

  const save = () => {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ pending, done: done.slice(-DONE_KEEP) }), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (e) { log({ type: 'pending_wake_save_failed', error: String(e?.message || e).slice(0, 160) }); }
  };
  const rememberDone = (key) => { if (!done.includes(key)) { done.push(key); if (done.length > DONE_KEEP) done.splice(0, done.length - DONE_KEEP); } };
  const disarm = (key) => { const t = timers.get(key); if (t) { clearTimer(t); timers.delete(key); } };
  const remove = (e) => { disarm(e.key); pending = pending.filter((x) => x !== e); };
  const finish = (e, how) => { remove(e); rememberDone(e.key); save(); log({ type: `pending_wake_${how}`, session: e.session, key: e.key, attempts: e.attempts, outcome: firstLine(e.text) }); };
  // parked: no timer, no attempt; kept on disk until resumed() or forgotten
  const hold = (e) => { disarm(e.key); if (e.parked) return; e.parked = true; save(); log({ type: 'pending_wake_parked', session: e.session, key: e.key }); };
  // The first line of the wake's text: what the session never got (the branch and the sha, for a lane result).
  const firstLine = (t) => String(t || '').split('\n')[0].trim().slice(0, 240);

  function arm(e, minMs = 0) {
    disarm(e.key);
    const t = setTimer(() => { timers.delete(e.key); return fire(e).catch((err) => log({ type: 'pending_wake_failed', key: e.key, error: String(err?.message || err).slice(0, 160) })); }, Math.max(minMs, e.due - now()));
    t?.unref?.();
    timers.set(e.key, t);
  }

  // one delivery attempt; force = the timeout path (does not need the session to be stopped)
  async function deliver(e, force, check = force ? canForce : canSend) {
    if (!pending.includes(e) || busy.has(e.key)) return false;
    busy.add(e.key);
    e.refused = false;   // a refusal is a send that threw; a session that is not ready is not a refusal
    try {
      if (!(await exists(e.session))) {
        if (await parked(e.session)) { hold(e); return false; }
        finish(e, 'session_gone'); return false;
      }
      if (!(await check(e.session))) return false;
      if (!pending.includes(e)) return false;   // delivered or cleared while we looked
      // asked right before typing: a reason drops the wake (owner 2026-12-03: a lane result for a session that ended on STATUS: done since)
      const why = await drop(e).catch(() => null);
      if (why) { finish(e, 'dropped'); log({ type: 'pending_wake_drop_reason', session: e.session, key: e.key, why: String(why).slice(0, 160) }); return false; }
      let text = e.text;
      try { text = (await refresh(e)) || e.text; } catch (err) { log({ type: 'pending_wake_refresh_failed', key: e.key, error: String(err?.message || err).slice(0, 160) }); }
      if (text !== (e.sent || e.text)) { e.sent = text; save(); }   // a restart in mid-send reports THIS text delivered (tester-3eb945285b)
      await send(e.session, text, e.by);
      finish(e, 'delivered');
      return true;
    } catch (err) { e.refused = true; log({ type: 'pending_wake_send_failed', session: e.session, key: e.key, error: String(err?.message || err).slice(0, 160) }); return false; } finally { busy.delete(e.key); }
  }

  async function fire(e) {
    if (!pending.includes(e)) return;
    if (await deliver(e, true)) return;
    if (!pending.includes(e) || e.parked) return;
    e.attempts += 1;
    if (e.attempts >= MAX_ATTEMPTS) { finish(e, 'gave_up'); return; }
    e.due = now() + timeoutMs; save(); arm(e);
  }

  return {
    // -> { queued: true } | { dup: true } | { ok: false }
    add({ session, key, text, by = 'integration' } = {}) {
      if (!session || !key || !text) return { ok: false };
      if (done.includes(key) || pending.some((e) => e.key === key)) return { dup: true };
      const e = { session: String(session), key: String(key), text: String(text), by, at: now(), due: now() + timeoutMs, attempts: 0 };
      pending.push(e); save(); arm(e);
      log({ type: 'pending_wake_queued', session: e.session, key: e.key });
      return { queued: true };
    },
    // the session stopped: deliver its pending wakes in order, each only if it can still be typed
    async onStop(session) {
      let n = 0;
      for (const e of pending.filter((x) => x.session === session)) { const went = await deliver(e, false); if (!went && pending.includes(e)) break; n++; }   // a dropped wake is not a stop
      return n;
    },
    // every session with a kept wake that is stopped right now gets it (a turn-end event lost to a restart or a hook failure must not leave the result waiting for the 5 min timer: 2026-11-26, a deploy's own restart ate the stop)
    // and one kept soonMs for a session idle at its prompt is typed even when canSend says no (the stop it waits for already happened)
    async sweep() {
      let n = 0;
      for (const s of new Set(pending.map((e) => e.session))) n += await this.onStop(s);
      for (const e of pending.filter((x) => now() - x.at >= soonMs)) {
        if (await deliver(e, false, canSoon)) { n++; continue; }
        if (!pending.includes(e) || e.parked) continue;
        // A pane that refused the text will refuse it again (no agent pane, a script-driven pane): count it, so the wake ends in
        // gave_up + a manager event instead of retrying every 20 s for ten minutes (2026-12-03, suggestion 4).
        if (e.refused) {
          e.attempts += 1;
          if (e.attempts >= MAX_ATTEMPTS) { finish(e, 'gave_up'); continue; }
        }
        if (!e.heldLogged) { e.heldLogged = true; let why = ''; try { why = String(await whyNot(e.session) || ''); } catch { /* best effort */ } log({ type: 'pending_wake_held', session: e.session, key: e.key, why: why.slice(0, 160) }); }
      }
      return n;
    },
    // the text reached the session another way (send-journal.js finished a send a restart interrupted): never type it again
    delivered(session, text) { for (const e of pending.filter((x) => x.session === session && (x.text === text || x.sent === text))) finish(e, 'delivered'); },
    has: (session) => pending.some((e) => e.session === session),
    pendingOf: (session) => pending.filter((e) => e.session === session).map((e) => ({ key: e.key, text: e.text, attempts: e.attempts, ...(e.parked ? { parked: true } : {}) })),
    // a parked session was resumed: its held wakes go out like any kept wake (the sweep types them once it is idle at its prompt,
    // the timer forces them after timeoutMs as usual)
    resumed(session) {
      let n = 0;
      for (const e of pending.filter((x) => x.session === session && x.parked)) { delete e.parked; e.attempts = 0; e.heldLogged = false; e.due = now() + timeoutMs; arm(e); n++; log({ type: 'pending_wake_resumed', session, key: e.key }); }
      if (n) save();
      return n;
    },
    // a parked session was discarded (the X on its Parked row): its held wakes end as session_gone, so the result reaches the manager
    gone(session) { for (const e of pending.filter((x) => x.session === session)) finish(e, 'session_gone'); },
    // the session ended: nothing to deliver any more
    forget(session) { for (const e of pending.filter((x) => x.session === session)) { remove(e); log({ type: 'pending_wake_cleared', session, key: e.key }); } save(); },
    seen: (key) => done.includes(key) || pending.some((e) => e.key === key),
    markDone(key) { rememberDone(key); save(); },   // a note that went out directly (lease notes): never queued afterwards
    // after a restart: read the file back and re-arm every wake with the time it has left
    restore() {
      if (!file) return 0;
      let j = null; try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return 0; }
      done = Array.isArray(j?.done) ? j.done.map(String) : [];
      pending = (Array.isArray(j?.pending) ? j.pending : []).filter((e) => e && e.session && e.key && e.text).map((e) => ({ session: String(e.session), key: String(e.key), text: String(e.text), by: e.by || 'integration', at: Number(e.at) || now(), due: Number(e.due) || now(), attempts: Number(e.attempts) || 0, ...(e.sent ? { sent: String(e.sent) } : {}), ...(e.parked ? { parked: true } : {}) }));
      for (const e of pending) if (!e.parked) arm(e, BOOT_DELAY_MS);
      return pending.length;
    },
    stop() { for (const k of [...timers.keys()]) disarm(k); },
    size: () => pending.length,
  };
}
