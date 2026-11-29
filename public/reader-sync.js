// Keeps the reader in step with the terminal in the background (owner 2026-11-29: "as soon as I click on a session I am expecting to see the
// same thing as the terminal, not wait 5s"). Two pieces, both free of DOM and fetch so they are tested with a fake clock:
//  - the visible reader: every new terminal text asks for the conversation again (createLiveSync);
//  - the other sessions: their conversation is loaded ahead of the click (nextWarm picks which one is due).

export const LIVE_GAP_MS = 250;      // between two refreshes of a visible reader (was 1 s: with the file written ~0.8 s after the screen, the reader lagged 2 s)
export const SETTLE_MS = 1500;       // one more after the screen went quiet: the session file can be written just after the screen showed the text

// poke(key): something new is on screen. One run at a time per key, `gapMs` between starts; a poke during a run or a gap gives one more run.
export function createLiveSync(run, { gapMs = LIVE_GAP_MS, settleMs = SETTLE_MS, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const m = new Map();
  function schedule(key, e) {
    if (e.running || e.timer) return;
    const wait = e.startedAt + gapMs - now();
    if (wait > 0) e.timer = setTimer(() => { e.timer = null; start(key, e); }, wait);
    else start(key, e);
  }
  function start(key, e) {
    e.dirty = false; e.running = true; e.startedAt = now();
    Promise.resolve().then(() => run(key)).catch(() => {}).then(() => { e.running = false; if (e.dirty) schedule(key, e); });
  }
  return {
    poke(key) {
      let e = m.get(key);
      if (!e) m.set(key, e = { running: false, dirty: false, startedAt: -Infinity, timer: null, settle: null });
      e.dirty = true;
      schedule(key, e);
      if (e.settle) clearTimer(e.settle);
      e.settle = setTimer(() => { e.settle = null; e.dirty = true; schedule(key, e); }, settleMs);
    },
  };
}

export const WARM_BUSY_MS = 15000;   // a hidden session that is printing: again at most this often (each answer can be 40 kB over a phone link)
export const WARM_IDLE_MS = 90000;   // a quiet one: a cheap check ("unchanged") now and then

// Is this hidden session's reader copy due? w = { at, hash } of its last background load (undefined = never loaded).
export function warmDue(w, st = {}, now = Date.now()) {
  if (!w) return true;
  const age = now - w.at;
  if (w.failed) return age >= WARM_BUSY_MS;
  if ((st.replyHash ?? '') !== w.hash) return true;
  const printedSince = Number.isFinite(st.lastActivitySec) && now - st.lastActivitySec * 1000 > w.at;
  return age >= (printedSince ? WARM_BUSY_MS : WARM_IDLE_MS);
}

// The next hidden session to load: never-loaded ones first, then the most recently active.
export function nextWarm(status, warmed, { skip = () => false, now = Date.now() } = {}) {
  let best = null, bestRank = null;
  for (const [n, st] of Object.entries(status || {})) {
    if (skip(n)) continue;
    const w = warmed.get(n);
    if (!warmDue(w, st, now)) continue;
    const rank = [w ? 1 : 0, st?.lastActivitySec ?? Infinity];
    if (!bestRank || rank[0] < bestRank[0] || (rank[0] === bestRank[0] && rank[1] < bestRank[1])) { best = n; bestRank = rank; }
  }
  return best;
}
