// Clickable URLs in the terminal cards. A pane snapshot is hard-wrapped by the agent (and by table cells: the URL
// continues in the same column on the next row, before the cell's closing "│"), so a URL can span several rows.
// urlChains() follows those wraps; the terminal turns each segment into a link to the whole URL.
import { fileUrl, mediaSpansIn } from './media-links.js';
import { filePathSpans } from './file-links.js';
import { dashboardUrl, readerOrigin } from './dash-links.js';

const URL_AT = /https?:\/\/[^\s│┃|<>"'`]+/g;
const TRAIL = /[.,;:!?)\]}>]+$/;
const BORDER = /^\s*[│┃|]/;
const MAX_ROWS = 12;
const WRAP_SLACK = 8;

// "report (https://...)": the agent prints a link as a label plus the URL in parentheses. In a table cell the label sits on
// the row above, in the URL's column. Returns the label's segment {row, x1, x2}, or null.
function labelOf(lines, row, line, tok, urlAt) {
  if (line[tok] !== '(' || urlAt !== tok + 1) return null;
  const before = /([^\s│┃|]+)[ \t]+$/.exec(line.slice(0, tok));
  if (before) return { row, x1: before.index, x2: before.index + before[1].length };
  const sameCell = /[│┃|]\s*$/.test(line.slice(0, tok));   // the "(" opens its cell (other columns may hold text): the label is above
  const prev = lines[row - 1];
  if (!sameCell || prev == null) return null;
  const w = /^[^\s│┃|()]+/.exec(prev.slice(tok));
  if (!w || (tok > 0 && !/[\s│┃|]/.test(prev[tok - 1] || ' '))) return null;
  return { row: row - 1, x1: tok, x2: tok + w[0].length };
}

// lines: array of row strings (0-based). Chains that START on `row`: [{ url, segs: [{ row, x1, x2 }] }] with x1 inclusive, x2 exclusive (0-based cells).
export function urlChains(lines, row, cols) {
  const line = lines[row] || '';
  const chains = [];
  for (const m of line.matchAll(URL_AT)) {
    const segs = [{ row, x1: m.index, x2: m.index + m[0].length }];
    let text = m[0];
    // a segment is "full" when it ends at the cell border (" │") or near the right edge of the terminal: the agent wraps a few
    // cells short of the edge (a margin, or a hanging indent under a tool result), so the edge itself is too strict
    const full = (l, x2) => BORDER.test(l.slice(x2)) || (x2 >= cols - WRAP_SLACK && !l.slice(x2).trim());
    let tok = m.index;   // the wrapped continuation starts under the token's first cell, e.g. under the "(" before the URL
    while (tok > 0 && !/[\s│┃|]/.test(line[tok - 1])) tok--;
    let cur = row, curLine = line, end = m.index + m[0].length, col = tok;
    while (full(curLine, end) && cur - row < MAX_ROWS) {
      const next = lines[cur + 1];
      if (next == null) break;
      const inTable = BORDER.test(curLine.slice(end));
      const start = inTable ? col : next.search(/\S/);
      if (start < 0 || (!inTable && start > 6)) break;
      const seg = /^[^\s│┃|<>"'`]+/.exec(next.slice(start));
      if (!seg || /^https?:\/\//.test(seg[0])) break;
      segs.push({ row: cur + 1, x1: start, x2: start + seg[0].length });
      text += seg[0];
      cur += 1; curLine = next; end = start + seg[0].length; col = start;
    }
    const url = text.replace(TRAIL, '');
    const cut = text.length - url.length;
    if (cut) {   // trim the trailing punctuation off the last segment(s)
      let left = cut;
      while (left > 0 && segs.length) {
        const last = segs[segs.length - 1], len = last.x2 - last.x1;
        if (len <= left) { left -= len; segs.pop(); } else { last.x2 -= left; left = 0; }
      }
    }
    if (url.length > 8 && segs.length) chains.push({ url, segs, label: labelOf(lines, row, line, tok, m.index) });
  }
  return chains;
}

// xterm link provider over a Terminal's active buffer. open(url) is called on click.
// A dashboard URL written as a loopback URL (http://127.0.0.1:7777/?usage-page=1) opens at the origin the reader
// is on: the owner reads the card on their phone, where 127.0.0.1 is the phone itself (dash-links.js).
// The links on buffer row y (1-based): [{ url, x1, x2 }] with 0-based cells, x2 exclusive.
function urlSpansOn(term, y, origin) {
  const buf = term.buffer.active;
  const first = Math.max(0, y - 1 - MAX_ROWS);
  const lines = [];
  for (let i = first; i <= y - 1 + MAX_ROWS && i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) || '');
  const out = [];
  for (let r = 0; r <= Math.min(y - first, lines.length - 1); r++) {
    for (const c of urlChains(lines, r, term.cols)) {
      const url = dashboardUrl(c.url, origin);
      for (const s of [...c.segs, ...(c.label ? [c.label] : [])]) {
        if (s.row + first === y - 1) out.push({ url, x1: s.x1, x2: s.x2 });
      }
    }
  }
  return out;
}

export function registerUrlLinks(term, open, origin = readerOrigin()) {
  term.registerLinkProvider({
    provideLinks(y, cb) {   // y is 1-based buffer row
      const out = urlSpansOn(term, y, origin).map((s) => ({ text: s.url, range: { start: { x: s.x1 + 1, y }, end: { x: s.x2, y } }, activate: () => open(s.url) }));
      cb(out.length ? out : undefined);
    },
  });
}

// A finger tap on a URL (bug: the Android app could not open links). xterm activates a link only after a mouse hover over
// it, which a touch never gives, so a tap did nothing. A touch tap (little movement, short) on a link cell opens it here;
// the click that follows is swallowed so a phone that does hover is not opened twice.
export function registerTapLinks(term, el, open, origin = readerOrigin()) {
  let down = null, handledAt = 0;
  el.addEventListener('pointerdown', (e) => { down = e.pointerType === 'mouse' ? null : { x: e.clientX, y: e.clientY, t: Date.now() }; }, true);
  el.addEventListener('pointerup', (e) => {
    const d = down; down = null;
    if (!d || e.pointerType === 'mouse' || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10 || Date.now() - d.t > 600) return;
    const screen = el.querySelector('.xterm-screen') || el;
    const r = screen.getBoundingClientRect();
    if (!r.width || !r.height || !term.cols || !term.rows) return;
    const col = Math.floor((e.clientX - r.left) / (r.width / term.cols));
    const row = Math.floor((e.clientY - r.top) / (r.height / term.rows));
    if (col < 0 || row < 0 || col >= term.cols || row >= term.rows) return;
    const hit = urlSpansOn(term, term.buffer.active.viewportY + row + 1, origin).find((s) => col >= s.x1 && col < s.x2);
    if (!hit) return;
    handledAt = Date.now();
    open(hit.url);
  }, true);
  el.addEventListener('click', (e) => { if (Date.now() - handledAt < 800) { e.stopPropagation(); e.preventDefault(); } }, true);
}

// Picture / video / page / PDF paths in the output open the file in a new tab (owner 2026-11-23: on the phone the card is the
// terminal, and "[file] out/ep01.mp4" was not clickable). A relative path resolves in the session's folder (/files-in/, server).
// One row only: an agent prints a file path unwrapped in practice. session() is read at click time: a card can be reused.
export function fileLinksOf(line, session) {
  return mediaSpansIn(line, { relative: true }).map((s) => ({ ...s, url: fileUrl(s.path, session) })).filter((s) => s.url);
}
// text files ("docs/X.md", "server.js:120") -> [{ path, line, line2, start, end }], for the file panel (owner 2026-11-23)
export function textLinksOf(line) {
  return filePathSpans(line, { bare: true });
}
export function registerFileLinks(term, session, open, openText = null) {
  term.registerLinkProvider({
    provideLinks(y, cb) {
      const line = term.buffer.active.getLine(y - 1)?.translateToString(true) || '';
      const out = fileLinksOf(line, session()).map((s) => ({ text: s.url, range: { start: { x: s.start + 1, y }, end: { x: s.end, y } }, activate: () => open(s.url) }));
      if (openText) for (const s of textLinksOf(line)) {
        if (!out.some((o) => s.start < o.range.end.x && s.end > o.range.start.x - 1)) out.push({ text: s.path, range: { start: { x: s.start + 1, y }, end: { x: s.end, y } }, activate: () => openText({ path: s.path, line: s.line, line2: s.line2 }) });
      }
      cb(out.length ? out : undefined);
    },
  });
}
