// Per-session owner settings (TASK-44 phase 5): priority P0|P1|P2 (default P2) and the pause hold.
// Persisted in $GHOSTY_STATE_DIR/sessions.json keyed by tmux session name:
//   { "<name>": { priority, paused, pausedAt, held?, seenAt } }
// `held` is the manager's own quota hold ({by:'manager', reason, at}); it is separate from the owner's `paused`.
// An entry is created the first time a session is seen (P2) and dropped once the session has been
// gone for more than 7 days. Nothing here touches tmux; server.js sends the keys.
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_PRIORITY, isPriority } from './public/prio.js';

const GONE_MS = 7 * 86400e3;
const SEEN_REFRESH_MS = 3600e3;   // seenAt is rewritten at most hourly, so the file is not hit every tick

export function createSessionMeta({ file, now = Date.now } = {}) {
  let data = {};
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    if (j && typeof j === 'object' && !Array.isArray(j)) data = j;
  } catch {}

  const save = () => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2));
      renameSync(`${file}.tmp`, file);
    } catch (e) { console.error('[session-meta] save', e.message); }
  };
  const entry = (name) => {
    let e = data[name];
    if (!e) { e = data[name] = { priority: DEFAULT_PRIORITY, paused: false, seenAt: now() }; save(); }
    return e;
  };
  const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

  return {
    // null when the session has no entry (unknown to the dashboard): callers pick their own default
    priorityIfKnown: (name) => (isPriority(data[name]?.priority) ? data[name].priority : null),
    priority: (name) => (isPriority(data[name]?.priority) ? data[name].priority : DEFAULT_PRIORITY),
    isPaused: (name) => !!data[name]?.paused,
    held: (name) => data[name]?.held || null,
    setHeld(name, held) { const e = entry(name); if (held) e.held = held; else delete e.held; save(); },
    pausedAt: (name) => (data[name]?.paused ? data[name].pausedAt || null : null),
    // Who started this session: 'owner' (dashboard create) | 'cbsession' (a terminal run) | '<tmux session>' (started by
    // another session through `cbsession`'s CBSESSION_BY / $TMUX_PANE detection). Worker auto-close uses this to skip
    // owner-started sessions. Empty / null / 'unknown' is also skipped (the tick sees the tmux session first).
    startedBy: (name) => (typeof data[name]?.startedBy === 'string' && data[name].startedBy ? data[name].startedBy : null),
    setStartedBy(name, sb) {
      const v = typeof sb === 'string' ? sb.trim() : '';
      if (!v) return;
      const e = entry(name);
      if (e.startedBy !== v) { e.startedBy = v; save(); }
    },
    // A session created through the API without the owner's dashboard screen (createSession { owner: false }): it keeps
    // owner-started bookkeeping for existing rules, but reserveForOwner accounts stay closed to it.
    nonOwnerStart: (name) => data[name]?.nonOwnerStart === true,
    setNonOwnerStart(name, v) {
      const e = entry(name);
      if (v === true) { if (e.nonOwnerStart !== true) { e.nonOwnerStart = true; save(); } }
      else if (e.nonOwnerStart !== undefined) { delete e.nonOwnerStart; save(); }
    },
    // Who asked for this session (owner 2026-11-29): 'owner' only when the owner explicitly asked an agent to start it (cbsession -O).
    // The requester closes it: an owner-requested session is never closed by the agent that started it. null = not recorded:
    // today's behaviour (startedBy) applies and nothing is closed on a guess.
    requestedBy: (name) => (data[name]?.requestedBy === 'owner' ? 'owner' : null),
    // a new start under a reused name sets it again: -O marks it, a start without -O clears an old mark
    setRequestedBy(name, v) {
      if (v === 'owner') { const e = entry(name); if (e.requestedBy !== v) { e.requestedBy = v; save(); } } else if (data[name]?.requestedBy !== undefined) { delete data[name].requestedBy; save(); }
    },
    // Started without the harness (the new-session dialog's harness tick unticked): Claude Code in --safe-mode, and no automatic
    // check (done check, goal check, wakes) types into it (check-guard.js). Set once at create; a reused name starts over (reset).
    noHarness: (name) => data[name]?.noHarness === true,
    setNoHarness(name) { const e = entry(name); if (e.noHarness !== true) { e.noHarness = true; save(); } },
    // Called every poll with the live names: registers new sessions and prunes long-gone ones.
    sync(liveNames) {
      const t = now();
      let dirty = false;
      for (const n of liveNames) {
        const e = data[n];
        if (!e) { data[n] = { priority: DEFAULT_PRIORITY, paused: false, seenAt: t }; dirty = true; }
        else if (t - (e.seenAt || 0) > SEEN_REFRESH_MS) { e.seenAt = t; dirty = true; }
      }
      const live = new Set(liveNames);
      for (const [n, e] of Object.entries(data)) {
        if (!live.has(n) && t - (e.seenAt || 0) > GONE_MS) { delete data[n]; dirty = true; }
      }
      if (dirty) save();
    },
    // Returns what changed: { priority?: 'P1', paused?: true }. Unchanged values are not reported.
    set(name, { priority, paused } = {}) {
      if (priority === undefined && paused === undefined) throw bad('priority (P0|P1|P2) or paused (boolean) required');
      if (priority !== undefined && !isPriority(priority)) throw bad('priority must be P0, P1 or P2');
      if (paused !== undefined && typeof paused !== 'boolean') throw bad('paused must be a boolean');
      const e = entry(name);
      const changed = {};
      if (priority !== undefined && e.priority !== priority) { e.priority = priority; changed.priority = priority; }
      if (paused !== undefined && !!e.paused !== paused) {
        e.paused = paused;
        if (paused) e.pausedAt = now(); else delete e.pausedAt;
        changed.paused = paused;
      }
      if (Object.keys(changed).length) save();
      return changed;
    },
    // A session that is created or killed starts over (a reused name must not inherit a hold).
    reset(name) { if (data[name]) { delete data[name]; save(); } },
    snapshot: () => structuredClone(data),
  };
}
