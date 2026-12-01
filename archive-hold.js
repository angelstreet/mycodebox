// A session the owner resumed on purpose is not parked again for the same archive (owner 2026-12-01: "every time i resume the
// vpt-streamer-host session it got automatically reparked"). `claude --resume` keeps the Remote Control session id, which the
// Claude app still lists as archived, so the 30 s auto-park saw "archived" and parked it again at once.
// A resume starts a grace window in which the session's bridge id (or none) is noted; afterwards the session is held while that id is
// unchanged. A new id (the owner reconnected Remote Control) ends the hold, so a later archive of the new one parks it as usual.
// The state is a small json file (a restart for a deploy must not bring the loop back). Pure apart from `read` / `write`.
export const GRACE_MS = 3 * 60e3;
const KEEP_MS = 30 * 86400e3;

export function createArchiveHold({ read, write, now = Date.now, graceMs = GRACE_MS }) {
  let state = null;
  const load = () => { if (!state) { try { state = JSON.parse(read()) || {}; } catch { state = {}; } } return state; };
  const save = () => { try { write(JSON.stringify(state)); } catch { /* a missed save only costs one more park */ } };
  return {
    // the owner (or a login swap) brought the session back
    resumed(name) { load()[name] = { at: now(), bridge: null }; save(); },
    // true: do not auto-park this session now. bridge = its Remote Control session id, '' when it has none.
    blocks(name, bridge) {
      const s = load(), rec = s[name];
      if (!rec) return false;
      const id = bridge || '';
      if (now() - rec.at < graceMs) { if (rec.bridge !== id) { rec.bridge = id; save(); } return true; }
      if (rec.bridge === null) rec.bridge = id;   // a restart inside the window: take the first id seen after it
      if (rec.bridge === id) return true;
      delete s[name]; save();
      return false;
    },
    prune() { const s = load(); let n = 0; for (const [k, v] of Object.entries(s)) if (now() - v.at > KEEP_MS) { delete s[k]; n++; } if (n) save(); },
    peek: () => ({ ...load() }),
  };
}
