// A pane whose window printed nothing since our last capture is not captured again (2026-11-29: ~10 tmux processes a second for
// 25 sessions, most of them idle). tmux's window_activity has 1 s resolution, so the copy is reused only when that second is
// unchanged AND earlier than the second of the capture: output in the capture's own second may have come after it. A full
// capture every PANE_REUSE_MAX_MS anyway, in case something changes the screen without output.
export const PANE_REUSE_MAX_MS = Number(process.env.PANE_REUSE_MAX_MS) || 30000;

// meta: { at: ms the last real capture started, winAct: window_activity (s) seen then, depth: lines captured then }; snap: { depth, cols, rows, alt } of that
// copy; p: this tick's pane { winAct, depth, cols, rows, alt }. -> boolean
export function paneReusable(meta, snap, p, now, maxMs = PANE_REUSE_MAX_MS) {
  if (!meta || !snap || !p?.winAct || meta.winAct !== p.winAct) return false;
  if (p.winAct >= Math.floor(meta.at / 1000)) return false;
  if (now - meta.at > maxMs) return false;
  // the depth of the last real capture wins: a capture at a new depth with the same text does not replace the snapshot (2026-11-30)
  return (meta.depth ?? snap.depth) === p.depth && snap.cols === p.cols && snap.rows === p.rows && snap.alt === !!p.alt;
}
