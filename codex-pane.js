// A Codex session has no session file the reader can read: its conversation is cut from the terminal, where `›` marks a prompt, but also
// the empty input box and the cursor of a menu. Both read as "You:" (owner 2026-11-30: "reader having issue to display codex terminal session").

const PROMPT = /^›(?:\s|$)/;   // column 0: Codex draws the box and its menus there
const FOOTER = /^\s{2}(?:gpt|codex|o\d)[\w.-]*(?: [\w-]+)? · |← for agents|\? for shortcuts|\d+% context left|f2 to view/i;
const OPTION = /^[›\s]\s*\d{1,2}\.\s+\S/;
const MENU_HINT = /\b(?:enter (?:to )?(?:select|confirm|continue)|esc (?:to )?(?:back|cancel|go back))\b/i;

const lastPrompt = (lines, within) => {
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - within; i--) if (PROMPT.test(lines[i])) return i;
  return -1;
};

// Where Codex's input box starts (the placeholder or a draft, then its footer), else -1.
export function codexBoxStart(lines) {
  const i = lastPrompt(lines, 14);
  if (i < 0 || !lines.slice(i + 1).some((l) => FOOTER.test(l))) return -1;
  let top = i;   // the limit warning sits right above the box
  while (top > 0 && (!lines[top - 1] || /^\s{10,}⚠/.test(lines[top - 1]))) top--;
  return top;
}

// Where an open menu starts (cursor on a numbered choice, a key hint below), else -1. The cursor may be below option 1.
export function codexMenuStart(lines) {
  let i = lastPrompt(lines, 20);
  if (i < 0 || !OPTION.test(lines[i]) || !lines.slice(i + 1).some((l) => MENU_HINT.test(l))) return -1;
  while (i > 0 && OPTION.test(lines[i - 1])) i--;
  return i;
}
