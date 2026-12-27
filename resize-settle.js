// After a window resize tmux reflows the old text at once (a full-width rule breaks into a line and a short stub) and the app redraws a moment
// later. A viewer must not see that in-between screen: it is held back until the app has redrawn (the text differs from the reflowed copy, then
// one more step for the rest of the redraw) or maxMs has passed (a shell that never redraws).
//   capture: async () -> { pane, cols, rows, alt }; -> the last good capture, or null when none worked
export async function settlePane({ capture, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, stepMs = 60, maxMs = 700 }) {
  const t0 = now();
  const take = async (prev) => { try { return await capture(); } catch { return prev; } };
  const first = await take(null);
  let last = first;
  while (now() - t0 < maxMs) {
    await sleep(stepMs);
    last = await take(last);
    if (first && last && last.pane !== first.pane) { await sleep(stepMs); return take(last); }
  }
  return last;
}

// The first line of `display-message ; capture-pane` run as one tmux command: the size the text below it was captured at.
export const SIZE_FORMAT = '#{pane_width}|#{pane_height}';
export function parseSized(stdout) {
  const i = stdout.indexOf('\n');
  const m = /^(\d+)\|(\d+)$/.exec(stdout.slice(0, Math.max(0, i)));
  if (!m) throw new Error('no pane size in the capture');
  return { cols: Number(m[1]), rows: Number(m[2]), pane: stdout.slice(i + 1) };
}
