// What the reader's play button can read (the same three choices as the clipboard menu, owner 2026-12-30): the latest reply,
// the full session or the summary. Pure text preparation, no DOM.
import { TOOL_LINE } from './tool-lines.js';
import { MEDIA_LINE } from './media-links.js';
import { closingKind } from './reader-summary.js';

export const SOURCE_LABELS = { reply: 'reply', full: 'full session', summary: 'summary' };
// One render per part: short enough that the first one starts soon (2000 chars took 30 s on a loaded codebox).
export const PART_MAX = 1000;

// Markdown as plain spoken text: code, tool lines, pictures, table rules and STATUS lines are left out.
export function speakable(text) {
  const out = [];
  let fence = false, prompt = false;
  for (const raw of String(text || '').split('\n')) {
    let l = raw.trim();
    if (l.startsWith('```')) { fence = !fence; continue; }
    if (fence || TOOL_LINE.test(l) || MEDIA_LINE.test(l) || /^<\/?pasted_content\b[^>]*>$/.test(l.replace(/^> ?/, '')) || closingKind(l) === 'status') continue;
    const quoted = /^>/.test(l);
    if (quoted) l = l.replace(/^> ?/, '').trim();
    l = l.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^(?:#{1,6}\s+|[-*+⏺●•]\s+|\d+[.)]\s+)/, '')
      .replace(/[*~`]+|[\u2500-\u257f]+/g, ' ').replace(/^\||\|$/g, '').replace(/\s*\|\s*/g, ', ').replace(/\s+/g, ' ').trim();
    if (!/[\p{L}\p{N}]/u.test(l)) { if (!quoted) prompt = false; continue; }
    if (quoted && !prompt) l = `Prompt: ${l}`;
    prompt = quoted;
    out.push(/[.!?:;,]$/.test(l) ? l : `${l}.`);
  }
  return out.join(' ');
}

// Cut at the last sentence end that fits, else at the last space, else mid-word.
export function speechParts(text, max = PART_MAX) {
  const parts = [];
  let rest = String(text || '').trim();
  while (rest.length > max) {
    const head = rest.slice(0, max + 1);
    let at = Math.max(...['. ', '! ', '? '].map((s) => head.lastIndexOf(s))) + 1;
    if (at < max / 2) at = head.lastIndexOf(' ');
    if (at <= 0) at = max;
    parts.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}
