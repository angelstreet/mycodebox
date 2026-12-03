// The open questions a session asks the owner in its own words (owner 2026-12-03): the "Open questions" block of its last
// reply. Pure, no DOM: the server (session-panel.js) and the browser (public/side-panel.js) read it the same way.
//
// A question list is a heading line ("Open questions", "Questions", "Waiting for you") and then numbered items. An item can
// carry its options ("- (a) ..." under it) and a recommendation ("Recommendation: (c)."). A line indented deeper than the
// list marker it belongs to is the wrapped tail of the line above (a narrow pane), so it is joined, not counted.
//
// -> { items: [{ n, what, options: [{ n, label, rec }], rec }] } | null   (null: no such block in this text)
import { unmark } from './status-line.js';

const HEAD = /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*(?:open\s+questions?|questions(?:\s+for\s+(?:the\s+)?owner)?|waiting\s+for\s+you)\s*(?:\*\*|__)?\s*:?\s*$/i;
const ITEM = /^(\d{1,2})[.)]\s+(.*)$/;
const END = /^(?:\W*status:|\W*verification:|\W*summary:|#{1,6}\s)/i;
const REC = /\brecommendation\s*:\s*\(?([A-Za-z0-9]{1,2})\)?/i;

// the marker and the text of a bullet line: "- text", "(a) text", "[1] text"
function bulletOf(t) {
  let m = /^\(([A-Za-z])\)\s+(.*)$/.exec(t);
  if (m) return { n: m[1], label: m[2] };
  m = /^\[([A-Za-z0-9])\]\s+(.*)$/.exec(t);
  if (m) return { n: m[1], label: m[2] };
  m = /^(?:[-*•])\s+(.*)$/.exec(t);
  if (!m) return null;
  const inner = /^\(([A-Za-z])\)\s+(.*)$/.exec(m[1]);   // "- (a) text": the letter is the option's number
  return inner ? { n: inner[1], label: inner[2] } : { n: '', label: m[1] };
}

export function openQuestionsOf(text) {
  const lines = String(text || '').split('\n');
  let at = -1;
  lines.forEach((l, i) => { if (HEAD.test(l)) at = i; });   // the last such heading wins
  if (at < 0) return null;
  const items = [];
  let cur = null, opt = null, itemIndent = -1, optIndent = -1;   // the list marker each line hangs on
  for (let i = at + 1; i < lines.length; i++) {
    const raw = lines[i], pad = raw.length - raw.trimStart().length, t = raw.trim();
    if (!t) { opt = null; continue; }                    // a blank line: the next line starts something new
    if (END.test(t)) break;                              // the STATUS line and the like end the block
    const im = ITEM.exec(t);
    if (im && pad <= 2) {                                // a new question
      cur = { n: im[1], what: im[2], options: [], rec: '' };
      items.push(cur); opt = null; itemIndent = pad; continue;
    }
    const bm = bulletOf(t);
    if (!cur && bm && pad <= 2) {                        // a bulleted question (no numbers)
      cur = { n: String(items.length + 1), what: bm.label, options: [], rec: '' };
      items.push(cur); opt = null; itemIndent = pad; continue;
    }
    if (cur) {
      if (bm && pad > itemIndent) {                      // an option of this question
        opt = { n: bm.n, label: bm.label, rec: false };
        cur.options.push(opt); optIndent = pad; continue;
      }
      if (opt && pad > optIndent) { opt.label += ' ' + t; continue; }   // the wrapped tail of an option
      if (pad > itemIndent) { cur.what += ' ' + t; continue; }           // the wrapped tail of the question
    }
    break;                                               // not part of the list
  }
  if (!items.length) return null;
  const out = [];
  for (const q of items) {
    const rec = REC.exec(q.what)?.[1] || q.options.map((o) => REC.exec(o.label)?.[1]).find(Boolean) || '';
    const options = q.options.map((o) => ({ n: o.n, label: unmark(o.label).replace(/\s+/g, ' ').trim(), rec: !!rec && o.n && o.n.toLowerCase() === rec.toLowerCase() }));
    out.push({ n: q.n, what: unmark(q.what).replace(/\s+/g, ' ').trim(), options, rec });
  }
  return { items: out };
}
