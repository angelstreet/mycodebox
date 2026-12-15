// The reader shows what the terminal already shows (owner 2026-11-29: "as soon as terminal shows a response the reader must show it").
// Claude Code writes a reply's text to the session file only once the whole message is done, the tool call after it included: measured
// 0.6 to 2.9 s after the screen, longer behind a long tool call. Until then the reader adds the newest reply text from the pane; once the file
// has it, the file's copy is shown alone. Pure (no DOM), shared by the browser and the tests.
const RULE = /^\s*[─━]{4,}/;
const BULLET = /^\s*[⏺●]\s+/;
const TOOL = /^\s*[⏺●]\s+[A-Za-z_][\w.:-]*\(/;
const PROMPT = /^\s*❯\s/;
const ENDS_BLOCK = /^\s*(?:⎿|[✻✶✳✢✽]\s|[*·]\s+(?:Compacting conversation|\S+)…)/;   // tool output or a spinner, including the two-word compaction label
const STRUCT = /^\s*(?:[-*•]\s|\d+[.)]\s|[│|┃#>]|```)/;   // a list item, table row, heading, quote or fence starts its own line
const NOTICE = /^Background command "[^\n]*" (?:completed|failed|was stopped)/;   // the harness's task notices: not reply text, never in the file
const keyOf = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// The pane wraps at its width: a plain continuation line goes back on the line it continues.
function joinWrapped(lines) {
  const out = [];
  for (const l of lines) {
    const t = l.trim();
    if (out.length && t && out[out.length - 1].trim() && !STRUCT.test(l)) out[out.length - 1] += ' ' + t;
    else out.push(t ? l.replace(/\s+$/, '') : '');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// pane: the ANSI-stripped screen; fileText: the conversation the reader holds. Returns the reply text of the current turn that is on
// screen and not yet in fileText ('' when the file is up to date). Tool calls are left to the file.
export function liveTailOf(pane, fileText, { keyChars = 32, minKey = 12, scan = 30000 } = {}) {
  const lines = String(pane || '').split('\n').map((l) => l.replace(/\s+$/, ''));
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  let end = lines.length;   // the input box: the second rule from the bottom
  for (let i = lines.length - 1, seen = 0; i >= 0 && i >= lines.length - 14; i--) if (RULE.test(lines[i]) && ++seen === 2) { end = i; break; }
  let start = 0;   // the current turn: after the owner's last prompt
  for (let i = end - 1; i >= 0; i--) if (PROMPT.test(lines[i])) { start = i + 1; break; }
  const blocks = [];
  let cur = null;
  for (let i = start; i < end; i++) {
    const l = lines[i];
    if (BULLET.test(l)) { cur = { tool: TOOL.test(l), lines: [l.replace(BULLET, '')] }; blocks.push(cur); continue; }
    if (!cur) continue;
    if (ENDS_BLOCK.test(l)) { cur = null; continue; }
    cur.lines.push(l.replace(/^ {2}/, ''));
  }
  const have = keyOf(String(fileText || '').slice(-scan));
  const out = [];
  for (let i = blocks.length - 1; i >= 0; i--) {   // newest first; the first block the file has ends the search
    if (blocks[i].tool) continue;
    const text = joinWrapped(blocks[i].lines);
    if (NOTICE.test(text)) continue;
    const key = keyOf(text).slice(0, keyChars);
    if (key.length < minKey) continue;
    if (have.includes(key)) break;
    out.unshift(text);
  }
  return out.join('\n\n');
}
