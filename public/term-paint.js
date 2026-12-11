// Repaint plan for a card's terminal. The old paint cleared the screen AND the scrollback and rewrote the whole pane every time the
// text changed, and a live session changes every second (timers, spinners): on a phone the card went blank and rebuilt in front of the
// reader, and the scroll position jumped. When only rows of the visible screen changed, overwrite just those rows in place: no clear,
// the scrollback is not touched, nothing blinks. Anything else (history line changed, line count changed past the screen, a resize)
// is a full repaint, exactly as before.
//   planPaint(prev, next, rows, fullscreen) -> { mode: 'skip' } | { mode: 'inplace', data } | { mode: 'full' }
// fullscreen: the pane is in the alternate screen (Claude Code fullscreen). It has no history: when the card shows fewer rows than the pane
// (the pane is left up to ROW_SLACK rows taller, fit-policy.js), the rows above the card's screen are the app's own top rows, redrawn on
// every tick. Counting them as a changed history line made about one tick in eight a full repaint, and the card flashed the text one row
// up and back (bug screenshot-blink-flash, 2026-12-11). With the same line count, those rows are simply overwritten in place.
// prev / next: the text as it was / will be written (after closeBgAtNewlines, no trailing newlines); prev null = nothing painted yet.
const SGR_RE = /\x1b\[[0-9;:]*m/g;
const RUNNING_LINE = /^Running .+ · \d+s\s*$/;
const unstyled = (line) => line.replace(SGR_RE, '').trim();

// A fullscreen app may briefly erase its running-command row between redraws. Keep that row only while every other row is identical;
// a new tool, reply, or turn replaces it immediately, and a genuinely finished command clears after a short grace period.
export function holdRunningLine(previous, next, elapsedMs, rows = 24) {
  if (!previous || elapsedMs > 5000) return next;
  const before = previous.split('\n'), after = next.split('\n');
  if (before.length !== after.length) return next;
  const i = before.findLastIndex((line) => RUNNING_LINE.test(unstyled(line)));
  if (i < before.length - rows || i < 0 || unstyled(after[i])) return next;
  // A context footer can tick independently; the conversation and the next rows must not have changed.
  const footer = (line) => /\bcontext\s+\d/.test(unstyled(line));
  if (before.some((line, at) => at !== i && line !== after[at] && !(at >= before.length - 2 && footer(line) && footer(after[at])))) return next;
  after[i] = before[i];
  return after.join('\n');
}

export function planPaint(prev, next, rows, fullscreen = false) {
  if (prev == null || !(rows >= 2)) return { mode: 'full' };
  if (prev === next) return { mode: 'skip' };
  const pl = prev.split('\n'); let nl = next.split('\n');
  // A bottom row that blanks and refills (a status line, a spinner) flips the line count by one each tick. Growing is an append, but
  // shrinking was a full repaint (clear + rewrite): the card flashed and the text bounced a row up and down every second. Keep the
  // painted height instead: pad the shorter text with blank rows (invisible), and report what was really written as `text`.
  if (pl.length > rows && nl.length < pl.length && pl.length - nl.length <= 2) { while (nl.length < pl.length) nl.push(''); next = nl.join('\n'); }
  if (prev === next) return { mode: 'skip', text: next };
  const app = fullscreen ? null : planAppend(pl, nl, rows);
  if (app) return { ...app, text: next };
  if (pl.length !== nl.length && Math.max(pl.length, nl.length) > rows) return { mode: 'full' };   // lines scrolled: the screen is not the same rows
  let d = 0;
  while (d < pl.length && d < nl.length && pl[d] === nl[d]) d++;
  const screenTop = pl.length > rows ? pl.length - rows : 0;   // first line the screen shows
  if (d < screenTop && !fullscreen) return { mode: 'full' };   // a line already in the scrollback changed
  // tmux -e carries colour state across lines: replay the head's SGR codes so the first row of the tail starts in the right state
  const carry = (nl.slice(0, screenTop).join('\n').match(SGR_RE) || []).join('');
  const tail = nl.slice(screenTop).map((l) => `${l}\x1b[K`).join('\r\n');
  return { mode: 'inplace', text: next, data: `\x1b[?25l\x1b[H\x1b[0m${carry}${tail}\x1b[J` };
}

// New output pushed k lines into the history (the usual tick of a working session): the old paint cleared the scrollback and rewrote
// 1000 lines every second, and a reader scrolled up in the card was yanked (an 11 000 px jump measured, bug scroll-not-fluid). Instead
// write the k new history lines and the new screen from the top row: the terminal scrolls them in by itself, the scrollback above is
// kept and the reader's viewport does not move. Only when the new history is the old one plus k lines at its end (the head may have
// dropped out of the capture window: the card simply keeps those older lines).
function planAppend(pl, nl, rows) {
  if (pl.length <= rows || nl.length <= rows) return null;
  const hp = pl.length - rows, hn = nl.length - rows;          // history lengths (lines above the screen)
  if (hp === hn) { let same = true; for (let i = 0; i < hp && same; i++) same = pl[i] === nl[i]; if (same) return null; }   // screen-only change: in place
  const last = pl[hp - 1];
  for (let a = hn - 1; a >= 1; a--) {                         // a = |new history without the k new lines|, smallest k first
    const k = hn - a;
    if (k > 4 * rows + 200) break;
    if (a > hp || nl[a - 1] !== last) continue;
    let ok = true;
    for (let i = 1; i <= a && ok; i++) ok = nl[a - i] === pl[hp - i];
    if (!ok) continue;
    const carry = (nl.slice(0, a).join('\n').match(SGR_RE) || []).join('');
    const tail = nl.slice(a).map((l) => `${l}\x1b[K`).join('\r\n');
    return { mode: 'append', k, data: `\x1b[?25l\x1b[H\x1b[0m${carry}${tail}\x1b[J` };
  }
  return null;
}
