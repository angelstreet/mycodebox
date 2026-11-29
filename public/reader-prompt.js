// What a waiting session is asking, cut from its terminal (owner 2026-11-29: "this reader is not updating": a question box was open and the
// reader ended on the tool's name, because the session file holds no readable question and the whole-conversation view dropped the pane tail).

const OPTION_RE = /^\s*[❯›>]?\s*(\d{1,2})\.\s+\S/;
const CURSOR_RE = /^\s*[❯›]\s*\d{1,2}\.\s+\S/;
const RULE_RE = /^\s*[─━═]{8,}/;   // also the bottom rule that carries the session's name
const MAX_LINES = 60;

// The open box (question, permission): from the rule above its first option to the end of the screen. '' when none is open.
export function promptBoxOf(pane) {
  const lines = String(pane || '').split('\n').map((l) => l.replace(/\s+$/, ''));
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  const from = Math.max(0, lines.length - MAX_LINES);
  let cursor = -1;
  for (let i = lines.length - 1; i >= from; i--) if (CURSOR_RE.test(lines[i])) { cursor = i; break; }
  if (cursor < 0) return '';
  if (lines.slice(from).filter((l) => OPTION_RE.test(l)).length < 2) return '';
  // up to option 1 (the cursor may be further down), then up to the rule that opens the box
  let first = cursor;
  for (let i = cursor; i >= from; i--) { const m = OPTION_RE.exec(lines[i]); if (m && m[1] === '1') { first = i; break; } }
  let top = -1;
  for (let i = first - 1; i >= from; i--) if (RULE_RE.test(lines[i])) { top = i; break; }
  const box = lines.slice(top >= 0 ? top + 1 : Math.max(from, first - 12)).filter((l) => !RULE_RE.test(l));
  while (box.length && !box[0]) box.shift();
  return box.join('\n').replace(/\n{3,}/g, '\n\n');
}
