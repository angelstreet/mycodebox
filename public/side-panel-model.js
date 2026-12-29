// Pure parts of the single card's right panel (side-panel.js): when it shows, finding a prompt in the reader, labels.
export const MIN_WIDTH = 1200;   // narrower, the panel leaves the card's header no room for the session name

// The session whose panel is on screen, or null: a computer, one card (card view, or a grid that holds one card), not read full screen, not in the simple view.
export function panelTarget({ phone, width, mode, active, gridNames = [], reading = false, simple = false }) {
  if (phone || width < MIN_WIDTH || reading || simple) return null;
  if (mode === 'card') return active || null;
  return mode === 'grid' && gridNames.length === 1 ? gridNames[0] : null;
}

// an attached file's long upload path says nothing in a two-line row
export const shortPrompt = (text) => String(text || '').replace(/@\S*\/uploads\/\S+/g, '[attachment]');

// What is left of a prompt once the reader rendered it: no attachment paths, links, markup or spacing.
export const jumpKey = (text) => String(text || '').replace(/(^|\s)@\S+/g, ' ').replace(/https?:\/\/\S+/g, ' ').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
// blocks: the reader's prompt blocks, oldest first (their text). newerSame: how many newer prompts start the same way ("continue").
// -> index of the block, or -1
export function findPrompt(blocks, text, newerSame = 0) {
  const key = jumpKey(text).slice(0, 40);
  if (!key) return -1;
  const keys = blocks.map(jumpKey);
  // a block that starts with the prompt wins over one that only quotes it
  for (const hit of [(k) => k.startsWith(key), (k) => k.includes(key)]) {
    const found = keys.map((k, i) => (hit(k) ? i : -1)).filter((i) => i >= 0);
    if (found.length) return found[Math.max(0, found.length - 1 - newerSame)];
  }
  return -1;
}
export const newerSameAs = (prompts, i) => { const key = jumpKey(prompts[i]?.text).slice(0, 40); return prompts.slice(0, i).filter((p) => jumpKey(p.text).includes(key)).length; };

// the prompt a decision came after (prompts newest first): its index, or -1
export const promptBefore = (prompts, at) => prompts.findIndex((p) => p.at && Date.parse(p.at) <= Date.parse(at));

export function whenLabel(at, now = new Date()) {
  const d = new Date(at);
  if (!at || Number.isNaN(d.getTime())) return '';
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === now.toDateString() ? hm : `${d.getDate()} ${d.toLocaleString('en-GB', { month: 'short' })} ${hm}`;
}
export const splitPath = (p) => { const s = String(p || ''), i = s.lastIndexOf('/'); return { name: s.slice(i + 1), dir: i > 0 ? s.slice(0, i) : '' }; };

// a long upload name says nothing in a one-line row: keep its head and its extension, "…" between
export function shortName(name, max = 34) {
  const s = String(name || '');
  if (s.length <= max) return s;
  const dot = s.lastIndexOf('.');
  const ext = dot > 0 && s.length - dot <= 8 ? s.slice(dot) : '';
  const keep = Math.max(2, max - 1 - ext.length);
  const head = Math.ceil(keep / 2);
  return `${s.slice(0, head)}…${s.slice(s.length - ext.length - (keep - head))}`;
}
