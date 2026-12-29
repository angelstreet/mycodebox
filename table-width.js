// Width for a window resize that keeps already-printed tables whole. An agent prints a box table once, at the pane's width then; narrowing the
// window a few columns below it makes tmux wrap every row's end onto a new line and the app never redraws it. The card shrinks its text to fit
// a wider grant (fit-font.js), so grant the table's width when it is close to what was asked. A much narrower card (a phone) keeps its own.
const BORDER = /^\s*[┌├└]─[─┬┼┴]*[┐┤┘]\s*$/;   // border rows only: every character is one column wide
export const MAX_EXTRA = 0.2;

// joined: the pane text with tmux's soft wraps joined (capture-pane -J).
export function keepTablesCols(cols, joined, maxExtra = MAX_EXTRA) {
  const limit = Math.floor(cols * (1 + maxExtra));
  let out = cols;
  for (const line of String(joined || '').split('\n')) {
    const w = line.trimEnd().length;
    if (w > out && w <= limit && BORDER.test(line)) out = w;
  }
  return out;
}
