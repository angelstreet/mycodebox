// The reader is told the moment a session file changes (owner 2026-11-29: "as soon as the terminal shows a response the reader must
// show it", it lagged 2 s and more). The pane is polled once a tick and Claude writes the file ~0.8 s after the screen shows the text, so
// the reader's ask on a pane change mostly found nothing new and waited a gap. Watching the file (inotify) of each session somebody has
// open makes the ask follow the write itself. Only viewed sessions are watched; a session id change (/clear, resume) moves the watch.
import { watch as fsWatch } from 'node:fs';

export function createTranscriptWatch({ findFile, onChange, watch = fsWatch, throttleMs = 40, retryMs = 10000, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const m = new Map();   // session -> { sid, file, w, timer }
  const missed = new Map();   // sid -> when its file was not found (a lookup reads every project folder: not again every tick)
  function stop(session) {
    const e = m.get(session);
    if (!e) return;
    m.delete(session);
    if (e.timer) clearTimer(e.timer);
    try { e.w?.close(); } catch { /* already closed */ }
  }
  // wanted: Map session -> claude session id (the sessions with a viewer). Missing files are looked up again on the next call.
  async function sync(wanted) {
    for (const s of [...m.keys()]) if (!wanted.has(s)) stop(s);
    await Promise.all([...wanted].map(async ([s, sid]) => {
      if (!sid) { stop(s); return; }
      const cur = m.get(s);
      if (cur && cur.sid === sid) return;
      stop(s);
      if (now() - (missed.get(sid) ?? -Infinity) < retryMs) return;
      const e = { sid, file: null, w: null, timer: null };
      m.set(s, e);
      const file = await Promise.resolve().then(() => findFile(sid)).catch(() => null);
      if (m.get(s) !== e) return;   // superseded while looking
      if (!file) { m.delete(s); missed.set(sid, now()); if (missed.size > 200) missed.delete(missed.keys().next().value); return; }
      missed.delete(sid);
      e.file = file;
      try {
        e.w = watch(file, { persistent: false }, (type) => {
          if (m.get(s) !== e) return;
          if (type === 'rename') { stop(s); onChange(s); return; }   // replaced or moved: watched again on the next sync
          if (e.timer) return;   // a burst of appends is one ask
          e.timer = setTimer(() => { e.timer = null; if (m.get(s) === e) onChange(s); }, throttleMs);
        });
        e.w.on?.('error', () => { if (m.get(s) === e) stop(s); });
      } catch { m.delete(s); }
    }));
  }
  return { sync, stop, stopAll: () => { for (const s of [...m.keys()]) stop(s); }, watched: () => [...m.keys()] };
}
