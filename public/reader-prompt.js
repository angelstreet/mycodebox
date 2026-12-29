// What a waiting session is asking, cut from its terminal (owner 2026-11-29: "this reader is not updating": a question box was open and the
// reader ended on the tool's name, because the session file holds no readable question and the whole-conversation view dropped the pane tail).
import { esc as escHtml } from './escape.js';

const OPTION_RE = /^\s*[❯›>]?\s*(\d{1,2})\.\s+\S/;
const CURSOR_RE = /^\s*[❯›]\s*\d{1,2}\.\s+\S/;
const RULE_RE = /^\s*[─━═]{8,}/;   // also the bottom rule that carries the session's name
const MAX_LINES = 60;

// A menu without numbers ("❯ No, exit" / "  Yes, I trust this repository", Claude's trust dialog; owner 2026-12-29: it read as the owner's own
// "You:" line). Told by its key help: the block of rows just above it, one of them under the cursor, the others aligned with its text.
const CONFIRM_RE = /\benter to (?:confirm|select)\b/i;
const PLAIN_CURSOR_RE = /^(\s*[❯›]\s+)\S/;
const indentOf = (l) => l.length - l.trimStart().length;
function plainMenuAt(lines) {
  let hint = lines.length - 1;
  while (hint >= 0 && !lines[hint].trim()) hint--;
  if (hint < 0 || !CONFIRM_RE.test(lines[hint])) return null;   // output below the key help: the menu was answered
  let end = hint;
  while (end > 0 && !lines[end - 1].trim()) end--;
  let first = end;
  while (first > 0 && lines[first - 1].trim() && !RULE_RE.test(lines[first - 1])) first--;
  const rows = lines.slice(first, end);
  const cursors = rows.filter((l) => PLAIN_CURSOR_RE.test(l));
  if (cursors.length !== 1 || rows.some((l) => OPTION_RE.test(l))) return null;
  const col = PLAIN_CURSOR_RE.exec(cursors[0])[1].length;
  const isOption = (l) => PLAIN_CURSOR_RE.test(l) || indentOf(l) === col;
  // a question written right above the choices, with no blank row between, is not a choice
  while (first < end && !isOption(lines[first])) first++;
  const opts = [];
  for (const l of lines.slice(first, end)) {
    if (isOption(l)) opts.push({ cur: PLAIN_CURSOR_RE.test(l), num: '', text: l.replace(/^\s*[❯›]\s+/, '').trim(), desc: [] });
    else if (indentOf(l) > col) opts[opts.length - 1].desc.push(l.trim());
    else return null;
  }
  return opts.length > 1 ? { first, opts } : null;
}

// The open box (question, permission): from the rule above its first option to the end of the screen. '' when none is open.
export function promptBoxOf(pane) {
  const lines = String(pane || '').split('\n').map((l) => l.replace(/\s+$/, ''));
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  const from = Math.max(0, lines.length - MAX_LINES);
  const plain = plainMenuAt(lines);
  let cursor = plain ? plain.first : -1;
  if (!plain) for (let i = lines.length - 1; i >= from; i--) if (CURSOR_RE.test(lines[i])) { cursor = i; break; }
  if (cursor < 0) return '';
  if (!plain && lines.slice(from).filter((l) => OPTION_RE.test(l)).length < 2) return '';
  // up to option 1 (the cursor may be further down), then up to the rule that opens the box
  let first = cursor;
  if (!plain) for (let i = cursor; i >= from; i--) { const m = OPTION_RE.exec(lines[i]); if (m && m[1] === '1') { first = i; break; } }
  let top = -1;
  for (let i = first - 1; i >= from; i--) if (RULE_RE.test(lines[i])) { top = i; break; }
  const box = lines.slice(top >= 0 ? top + 1 : Math.max(from, first - 12)).filter((l) => !RULE_RE.test(l));
  while (box.length && !box[0]) box.shift();
  return box.join('\n').replace(/\n{3,}/g, '\n\n');
}

// ------ the open box, drawn the way the terminal draws it (owner 2026-12-04) ------
// The pane capture comes out flat: the panel, the quoted question, the cursor's blue
// option and the dim descriptions and key help are all one colour. Laid out again from
// the box text, it keeps the terminal's roles: an inset panel, the question beside its
// left rule, the selected option in Claude's selection blue, everything secondary dim.
// Wrapped prose is joined back into one line; only a change of indentation (a command
// in a permission box) starts a new line.
const TAB_RE = /^\s*(?:[□☐▢☒☑✔▣←→])/;
const OPTION_LINE_RE = /^(\s*)([❯›>])?\s*(\d{1,2})\.\s+(.*)$/;
const HINT_RE = /(?:Enter to select|Esc to cancel|Tab\/Arrow|↑\/↓|\bctrl\b)/i;

// The same box as a pane transcript writes it (server.js transcriptOf): the cursor line becomes the owner's "**You:**" line.
// A session with no conversation file has its whole reply cut from the pane, so the box is already in the reader text; the
// styled panel replaces that copy instead of being shown under it.
export function promptBoxInText(box) {
  return String(box || '').split('\n').map((l) => (/^\s*[❯›>]\s+\S/.test(l) ? l.replace(/^(\s*)[❯›>]\s+/, '**You:** ') : l)).join('\n');
}

// Replace the flat copy a pane text already holds with the box it belongs to. The match is the longest tail of the box found in the
// text (a pane reply can carry a line of the reply above the box, which promptBoxOf's fallback window took in). -> { text, box } | null.
// Blank lines are matched loosely: the transcript writes one above its "**You:**" line where the terminal has none.
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function cutPromptBox(text, box) {
  const src = String(text);   // trimmed by its writer: the box's first line may have lost its indent there
  const lines = String(box || '').replace(/^\n+/, '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const rest = lines.slice(i).join('\n').replace(/^\n+/, '');
    if (!rest.trim()) continue;
    for (const form of [promptBoxInText(rest), rest]) {
      const re = new RegExp(form.trimStart().split('\n').map(escRe).join('\\s*\\n\\s*'), 'g');
      let m, last = null;
      while ((m = re.exec(src))) last = m;   // the open box is the last copy on screen
      if (last) return { text: `${src.slice(0, last.index)}${src.slice(last.index + last[0].length)}`.replace(/\s+$/, ''), box: rest };
    }
  }
  return null;
}

// The box taken apart: { lines, head, headEnd, first, opts, hintAt, end, h }; first < 0 when it holds no choices.
function parseBox(box) {
  const lines = String(box || '').replace(/\r/g, '').split('\n').map((l) => l.replace(/\s+$/, ''));
  // key help: the last screenful's line that carries it (a line of input may sit below it)
  let hintAt = -1;
  for (let i = lines.length - 1, seen = 0; i >= 0 && seen < 6; i--) {
    if (!lines[i].trim()) continue;
    seen++;
    if (HINT_RE.test(lines[i])) { hintAt = i; break; }
  }
  const end = hintAt >= 0 ? hintAt : lines.length;
  // the box header: the question tab ("□ Phone prompt") or a multi-question tab strip
  let h = 0;
  while (h < end && !lines[h].trim()) h++;
  let headEnd = h;
  while (headEnd < end && TAB_RE.test(lines[headEnd])) headEnd++;
  const head = lines.slice(h, headEnd).map((l) => l.trim()).filter(Boolean);
  const plainMenu = plainMenuAt(lines);
  if (plainMenu) return { lines, head, headEnd, h, hintAt, end, ...plainMenu };
  // option 1 opens the choice list; the cursor may sit further down, as in promptBoxOf
  let cursor = -1;
  for (let i = headEnd; i < end; i++) if (CURSOR_RE.test(lines[i])) cursor = i;
  let first = -1;
  for (let i = cursor >= 0 ? cursor : end - 1; i >= headEnd; i--) {
    const m = OPTION_LINE_RE.exec(lines[i]);
    if (m && m[3] === '1') { first = i; break; }
  }
  if (first < 0) for (let i = headEnd; i < end; i++) if (OPTION_LINE_RE.test(lines[i])) { first = i; break; }
  // the choices: an option line, then its description lines (the cursor sets the blue one)
  const opts = [];
  for (let i = first; first >= 0 && i < end; i++) {
    const l = lines[i];
    const m = OPTION_LINE_RE.exec(l);
    if (m) { opts.push({ cur: !!m[2], num: m[3], text: m[4].trim(), desc: [] }); continue; }
    if (!l.trim()) continue;
    if (opts.length) opts[opts.length - 1].desc.push(l.trim());
  }
  return { lines, head, headEnd, h, hintAt, end, first, opts };
}

// The open menu as the server's chooser (menu-choice.js) and the reader's buttons both name it: the text above the choices, and the choices.
// `ask` tells one prompt from the next: two permission prompts have the same "1. Yes". -> { ask, options: [{ label, cur }] } | null
export function menuOf(box) {
  const p = parseBox(box);
  if (p.first < 0 || p.opts.length < 2) return null;
  const ask = p.lines.slice(0, p.first).join(' ').replace(/\s+/g, ' ').trim();
  return { ask, options: p.opts.map((o) => ({ label: o.text, cur: o.cur })) };
}

// `whole`: the box as promptBoxOf cut it, when `box` is the shorter copy cutPromptBox found; the buttons carry its ask.
export function promptBoxHtml(box, whole = box) {
  const { lines, head, headEnd, h, hintAt, end, first, opts } = parseBox(box);
  // an unreadable box still shows its text, dim rather than coloured as choices
  if (first < 0) {
    const plain = lines.slice(h, end).map((l) => l.trim()).filter(Boolean).map((l) => `<div class="rdq-ql">${escHtml(l)}</div>`).join('');
    return `<div class="rdq"><div class="rdq-q">${plain}</div></div>`;
  }
  // the question: wrapped lines (one indent) join, an indented command stays its own line
  const qBlocks = [];
  let block = null;
  for (const l of lines.slice(headEnd, first)) {
    if (!l.trim()) { block = null; continue; }
    const ind = l.length - l.trimStart().length;
    if (block && ind === block.ind) block.text.push(l.trim());
    else { block = { ind, text: [l.trim()] }; qBlocks.push(block); }
  }
  const ask = menuOf(whole)?.ask ?? '';
  const headHtml = head.map((l) => `<div class="rdq-tab${/^[←→]/.test(l) ? ' strip' : ''}">${escHtml(l)}</div>`).join('');
  const qHtml = qBlocks.length
    ? `<div class="rdq-q">${qBlocks.map((b) => `<div class="rdq-ql">${escHtml(b.text.join(' '))}</div>`).join('')}</div>`
    : '';
  const optsHtml = opts.map((o, i) => `<button type="button" data-choose="${i}" data-label="${escHtml(o.text)}" data-ask="${escHtml(ask)}" class="rdq-opt${o.cur ? ' cur' : ''}"><span class="rdq-ptr">${o.cur ? '❯' : ''}</span>${o.num ? `<span class="rdq-n">${o.num}.</span>` : ''}<span class="rdq-t">${escHtml(o.text)}</span></button>${
    o.desc.length ? `<div class="rdq-desc">${escHtml(o.desc.join(' '))}</div>` : ''}`).join('');
  const hintHtml = hintAt >= 0 ? `<div class="rdq-hint">${escHtml(lines[hintAt].trim())}</div>` : '';
  const under = hintAt >= 0 ? lines.slice(hintAt + 1).map((l) => l.trim()).filter(Boolean) : [];
  const underHtml = under.length ? `<div class="rdq-extra">${under.map(escHtml).join('<br>')}</div>` : '';
  return `<div class="rdq">${headHtml}${qHtml}<div class="rdq-opts">${optsHtml}</div>${hintHtml}${underHtml}</div>`;
}
