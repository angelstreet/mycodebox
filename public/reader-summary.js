// The owner's summary of a turn (owner 2026-11-28, docs/READER-SUMMARY.md): a line `Summary:` and then 1 to 10 short lines, written
// by the agent before `Verification:` and the STATUS line. Bullet points are an accepted form (owner 2026-12-06).
// Pure, no DOM: the server (/api/reply, done-check.js) and the reader share it.
export const SUMMARY_MAX_LINES = 10, SUMMARY_MAX_CHARS = 160;

const GLYPH = /^\s*[⏺●•]\s+/;
const HEADER = /^[*_#\s]*summary[*_]*\s*:?[*_]*\s*$/i;           // `Summary:`, `**Summary:**`, `**Summary**:`, and a bare `Summary` (owner 2026-12-05: agents looped on a missing colon)
const INLINE = /^[*_#\s]*summary[*_]*\s*:[*_]*\s*(\S.*)$/i;      // `Summary: <first line>` on the header row (2026-12-05)
const SUMMARY_START = /^[*_#\s]*summary[*_]*\s*:/i;              // the reader's frame starts here too: `Summary: <sentence>`
const VERIF = /^[*_#\s]*verification[*_]*\s*:/i;                 // `Verification:` (the checks; trailing text is kept)
const STATUS = /^[*_#\W]*status\s*:/i;                        // the STATUS line
// The checks or the STATUS line end the block, with or without their colon (`Verification` on its own row was counted as a
// summary line and pushed a 10-line block over the cap). A line that only starts with the word (`Status of the Pi ...`) does not.
const END = /^[*_#\W]*(?:verification|status)\s*(?::|$)/i;
const BULLET = /^(?:[-*•●⏺]|\d+[.)])\s+/;                    // markdown, a pane glyph, or a numbered row
const indentOf = (l) => /^\s*/.exec(l)[0].length;

// -> { lines, tooLong, lineCount, bulleted } for the LAST `Summary:` block in `text`, or null when there is none. A pane row indented
// deeper than the block's first line and not a new bullet is the wrapped tail of the line above (a narrow tmux pane), so it is joined, not
// counted. A bullet is a bullet even when it is a `•` glyph: its marker is read from the raw row before the glyph is blanked, so a
// bulleted list is never mistaken for wrapped text (owner 2026-12-06: bullets are good).
export function summaryOf(text) {
  const raw = String(text || '').split('\n').map((l) => l.replace(/\s+$/, ''));
  const all = raw.map((l) => l.replace(GLYPH, (m) => ' '.repeat(m.length)));
  const isBullet = raw.map((l) => BULLET.test(l.trimStart()));
  let at = -1;
  all.forEach((l, i) => { if (HEADER.test(l) || INLINE.test(l)) at = i; });
  if (at < 0) return null;
  const out = [], bulletAt = [];
  const first = INLINE.exec(all[at]);
  if (first && !HEADER.test(all[at])) { out.push(first[1].trim()); bulletAt.push(false); }
  let base = -1;
  for (let i = at + 1; i < all.length; i++) {
    const l = all[i], t = l.trim();
    if (!t) {   // a blank line ends the block unless a list goes on after it
      const j = all.findIndex((x, k) => k > i && x.trim());
      if (out.length && j >= 0 && isBullet[j] && !END.test(all[j].trim())) continue;
      if (out.length) break;
      continue;
    }
    if (END.test(t) || HEADER.test(l)) break;
    if (base < 0) base = indentOf(l);
    if (out.length && indentOf(l) > base && !isBullet[i] && !BULLET.test(t)) { out[out.length - 1] += ' ' + t; continue; }
    out.push(t); bulletAt.push(isBullet[i]);
  }
  const lines = out.map((l) => l.replace(BULLET, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  return { lines, lineCount: lines.length, tooLong: lines.length > SUMMARY_MAX_LINES || lines.some((l) => l.length > SUMMARY_MAX_CHARS), bulleted: bulletAt.some(Boolean) };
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

// A `Goal:` written right before the closing block belongs inside the reader's frame (owner 2026-12-06). blocks: the HTML rendered
// so far -> the index where that frame opens: the Goal paragraph when only goal-header paragraphs (Done when, Time box, their list)
// follow it, else the end. Work, a prompt or other prose in between leaves the Goal where it is.
const P = '^<p>(?:[⏺●•]\\s+)?(?:<(?:b|strong)>)?';
const GOAL_P = new RegExp(P + 'Goal\\s*(?:<\\/(?:b|strong)>)?\\s*:', 'i');
const GOAL_TAIL_P = new RegExp(`${P}(?:Done when|Time box)\\b|^<p>(?:[-•]|\\(?\\d+[.)])\\s`, 'i');
export function goalStart(blocks) {
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (GOAL_P.test(blocks[i])) return i;
    if (!GOAL_TAIL_P.test(blocks[i])) break;
  }
  return blocks.length;
}

// A STATUS line shown outside the frame and then again, word for word, inside it is shown once: the framed one (owner 2026-12-06).
// "Same response" = no prompt of the owner in between; isOwner(text) says whether a `> ` block is theirs (a harness check is not).
// -> Map(first line of a copy to hide -> the line after it, its wrapped rows included).
export function repeatedStatus(lines, isOwner = () => true) {
  const hide = new Map();
  let loose = [], prompt = [], boxed = false, fence = false;
  const endPrompt = () => { if (prompt.length && isOwner(prompt.join(' '))) loose = []; prompt = []; };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*```/.test(l)) { fence = !fence; continue; }
    if (fence) continue;
    if (/^> ?/.test(l)) { if (!/^> ?<\/?pasted_content\b/.test(l)) prompt.push(l.replace(/^> ?/, '')); boxed = false; continue; }
    endPrompt();
    const kind = /^ {4}/.test(l) ? null : closingKind(l);
    if (kind === 'summary' || kind === 'verification') boxed = true;
    if (kind !== 'status') continue;
    let text = l, k = i + 1;
    while (k < lines.length && /^\s{2,}\S/.test(lines[k]) && !closingKind(lines[k].trim())) text += ' ' + lines[k++];
    text = text.replace(GLYPH, '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
    if (!boxed) loose.push({ i, k, text });
    else for (const s of loose) if (s.text === text) hide.set(s.i, s.k);
    boxed = false;
    i = k - 1;
  }
  return hide;
}

// What the play button reads when a summary exists: its lines as sentences, '' otherwise.
export function spokenSummaryOf(lines) {
  if (!Array.isArray(lines) || !lines.length) return '';
  return lines.map((l) => String(l).replace(/[*`]+/g, '').trim()).filter(Boolean).map((l) => /[.!?:]$/.test(l) ? l : l + '.').join(' ');
}
