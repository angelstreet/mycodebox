// The open questions a session asks the owner in its own words (owner 2026-12-03): the "Open questions" block of its last
// reply. Pure, no DOM: the server (session-panel.js) and the browser (public/side-panel.js) read it the same way.
//
// A question list is a heading line ("Open questions", "Questions", "Waiting for you") and then numbered items. An item can
// carry its options ("- (a) ..." under it) and a recommendation ("Recommendation: (c)."). A line indented deeper than the
// list marker it belongs to is the wrapped tail of the line above (a narrow pane), so it is joined, not counted.
//
// -> { items: [{ n, what, options: [{ n, label, rec }], rec }] } | null   (null: no such block in this text)
import { unmark } from './status-line.js';

const HEAD = /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*(?:open\s+questions?|questions(?:\s+for\s+(?:the\s+)?owner)?|waiting\s+for\s+you|suggestions)\s*(?:\*\*|__)?\s*:?\s*$/i;
const ITEM = /^(Q\d{1,2}[.):]?|\d{1,2}[.)])\s+(.*)$/i;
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

function summaryChoicesOf(lines) {
  const start = lines.findLastIndex((l) => /^\s*summary\s*:\s*$/i.test(l));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && /^(?:verification|status)\s*:/i.test(l.trim()));
  const part = lines.slice(start + 1, end < 0 ? undefined : end);
  const decide = part.find((l) => /^\s*you decide\s*:/i.test(l));
  if (!decide) return null;
  const what = decide.trim().replace(/^you decide\s*:\s*/i, '');
  const choices = part.map((l) => /^\s*choice\s+(\d{1,2})\s*:\s*(.+)$/i.exec(l)).filter(Boolean);
  const inline = what.match(/:\s*\d{1,2}\s+/)?.index;
  const labels = inline == null ? [] : [...what.slice(inline + 1).matchAll(/(?:^|[,;])\s*(\d{1,2})\s+([^,;]+)/g)];
  const options = (labels.length ? labels.map((m) => ({ n: m[1], label: m[2].trim() }))
    : choices.map((m) => ({ n: m[1], label: m[2].trim() }))).map((o) => {
    const detail = labels.length && choices.find((m) => m[1] === o.n)?.[2].trim();
    return { ...o, label: detail ? `${o.label} — ${detail}` : o.label };
  });
  if (options.length < 2) return null;
  return { items: options.map((o) => ({ n: o.n, what: o.label, options: [], rec: '' })) };
}

export function openQuestionsOf(text) {
  const lines = String(text || '').split('\n');
  let at = -1;
  lines.forEach((l, i) => { if (HEAD.test(l)) at = i; });   // the last such heading wins
  if (at < 0) {
    if (!/\bSTATUS:\s*needs-(?:owner|manager|starter)\b/i.test(text)) return null;
    const end = lines.findIndex((l) => /^\s*(?:verification|summary|status)\s*:/i.test(l));
    const direct = (end < 0 ? lines : lines.slice(0, end)).filter((l) => /^(?:Q\d{1,2}[.):]?\s+.+|\d{1,2}[.)]\s+.*\?)/i.test(l.trim()));
    if (direct.length >= 2) return { items: direct.map((l) => {
      const m = ITEM.exec(l.trim());
      return { n: m[1].replace(/[.):]$/, ''), what: unmark(m[2]).trim(), options: [], rec: '' };
    }) };
    return summaryChoicesOf(lines);
  }
  const items = [];
  let cur = null, opt = null, itemIndent = -1, optIndent = -1;   // the list marker each line hangs on
  for (let i = at + 1; i < lines.length; i++) {
    const raw = lines[i], pad = raw.length - raw.trimStart().length, t = raw.trim();
    if (!t) { opt = null; continue; }                    // a blank line: the next line starts something new
    if (END.test(t)) break;                              // the STATUS line and the like end the block
    if (/^(?:worth doing|smaller)\s*:\s*$/i.test(t)) continue; // suggestion groups share one list
    const im = ITEM.exec(t);
    if (im && pad <= 2) {                                // a new question
      cur = { n: im[1].replace(/[.):]$/, ''), what: im[2], options: [], rec: '' };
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
