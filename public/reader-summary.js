// The owner's summary of a turn (owner 2026-11-28, docs/READER-SUMMARY.md): a line `Summary:` and then 1 to 10 short plain lines, written
// by the agent before `Verification:` and the STATUS line. Pure, no DOM: the server (/api/reply, done-check.js) and the reader share it.
export const SUMMARY_MAX_LINES = 10, SUMMARY_MAX_CHARS = 160;

const GLYPH = /^\s*[⏺●•]\s+/;
const HEADER = /^[*_#\s]*summary[*_]*\s*:?[*_]*\s*$/i;           // `Summary:`, `**Summary:**`, `**Summary**:`, and a bare `Summary` (owner 2026-12-05: agents looped on a missing colon)
const INLINE = /^[*_#\s]*summary[*_]*\s*:[*_]*\s*(\S.*)$/i;      // `Summary: <first line>` on the header row (2026-12-05)
const SUMMARY_START = /^[*_#\s]*summary[*_]*\s*:/i;              // the reader's frame starts here too: `Summary: <sentence>`
const VERIF = /^[*_#\s]*verification[*_]*\s*:/i;                 // `Verification:` (the checks; trailing text is kept)
const STATUS = /^[*_#\W]*status\s*:/i;                        // the STATUS line
const END = /^[*_#\W]*(?:verification|status)\s*:/i;          // the checks or the STATUS line end the block
const BULLET = /^(?:[-*•]|\d+[.)])\s+/;
const indentOf = (l) => /^\s*/.exec(l)[0].length;

// -> { lines, tooLong, lineCount } for the LAST `Summary:` block in `text`, or null when there is none. A pane row indented deeper than the
// block's first line and not a new bullet is the wrapped tail of the line above (a narrow tmux pane), so it is joined, not counted.
export function summaryOf(text) {
  const all = String(text || '').split('\n').map((l) => l.replace(GLYPH, (m) => ' '.repeat(m.length)).replace(/\s+$/, ''));
  let at = -1;
  all.forEach((l, i) => { if (HEADER.test(l) || INLINE.test(l)) at = i; });
  if (at < 0) return null;
  const out = [];
  const first = INLINE.exec(all[at]);
  if (first && !HEADER.test(all[at])) out.push(first[1].trim());
  let base = -1;
  for (let i = at + 1; i < all.length; i++) {
    const l = all[i], t = l.trim();
    if (!t) {   // a blank line ends the block unless a list goes on after it
      const next = all.slice(i + 1).find((x) => x.trim());
      if (out.length && next !== undefined && BULLET.test(next.trim()) && !END.test(next.trim())) continue;
      if (out.length) break;
      continue;
    }
    if (END.test(t) || HEADER.test(l)) break;
    if (base < 0) base = indentOf(l);
    if (out.length && indentOf(l) > base && !BULLET.test(t)) { out[out.length - 1] += ' ' + t; continue; }
    out.push(t);
  }
  const lines = out.map((l) => l.replace(BULLET, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  return { lines, lineCount: lines.length, tooLong: lines.length > SUMMARY_MAX_LINES || lines.some((l) => l.length > SUMMARY_MAX_CHARS) };
}

// Why a Summary block fails, in one plain sentence the agent can act on (owner 2026-12-05: agents re-sent a block over and over, told only
// "over 10 lines of 160 characters"), or '' when it passes. sm: summaryOf(text).
export function summaryWhy(sm) {
  if (!sm) return 'there is no `Summary:` line (write `Summary:` alone on its own row, then each summary line on its own row under it)';
  if (!sm.lines.length) return 'the `Summary:` block has no lines under it';
  const what = [
    ...(sm.lines.length > SUMMARY_MAX_LINES ? [`it has ${sm.lines.length} lines, the most is ${SUMMARY_MAX_LINES}`] : []),
    ...sm.lines.map((l, i) => ({ n: i + 1, len: l.length, head: l.slice(0, 40) })).filter((x) => x.len > SUMMARY_MAX_CHARS)
      .map((x) => `line ${x.n} ("${x.head}…") is ${x.len} characters, the most is ${SUMMARY_MAX_CHARS}`),
  ];
  return what.join('; ');
}

// Which part of a turn's closing block a line opens, for the reader's frame around it (owner 2026-12-05: the summary / verification /
// STATUS block needed a readable separator): 'summary', 'verification', 'status', or null. A `Summary:` with text after it still opens
// the frame (the agent skipped the bare-header form; owner 2026-12-05), while `summaryOf` keeps the bare-header rule for the audio.
export function closingKind(line) {
  const t = String(line == null ? '' : line).replace(GLYPH, (m) => ' '.repeat(m.length)).replace(/\s+$/, '');
  if (SUMMARY_START.test(t)) return 'summary';
  if (VERIF.test(t)) return 'verification';
  if (STATUS.test(t)) return 'status';
  return null;
}

// What the play button reads when a summary exists: its lines as sentences, '' otherwise.
export function spokenSummaryOf(lines) {
  if (!Array.isArray(lines) || !lines.length) return '';
  return lines.map((l) => String(l).replace(/[*`]+/g, '').trim()).filter(Boolean).map((l) => /[.!?:]$/.test(l) ? l : l + '.').join(' ');
}
