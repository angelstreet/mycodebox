// Open list (owner 2026-12-27): "done is all goals achieved". Session swarm-test-coverage-plan published a status page (/p/t332/) with a
// "Not done yet" list of five items, then ended `STATUS: done` with `leftovers none`: the closing review was the only place the checks
// read, so the open list on the page (and the same list in the reply) never held the done. A done that answers one step or one
// question of a task with open items is the same lie. This module finds such lists:
//   - in the reply: a heading or label "Not done yet", "Still open", "Remaining", "Left to do", "To do", "Open items", "Outstanding",
//     "Unfinished", followed by list items (or `Label: item` on the same line), and unchecked boxes `- [ ] item`;
//   - on the pages the session published (`page publish`, meta.session), unless its result was accepted as final after the page's
//     last update (accept_final, final-accept.js).
// Used by the Stop hook (scripts/closing-guard-hook.js) and the done-check (done-check.js, (N)). Pure parsers plus one sync page read.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listPages, pagesDir } from './pages.js';

const HEAD_RE = /^(?:not (?:yet )?(?:done|finished|built|started)(?: yet)?|still (?:open|to do|left)|open (?:items?|work|points?|tasks?|parts?|goals?)|remaining(?: (?:work|items?|tasks?|steps?|goals?))?|what(?:'s| is) (?:left|still open)|left to do|to ?do|outstanding(?: items?| work)?|unfinished(?: work| items?)?|not (?:yet )?reached)$/i;
const NOTHING_RE = /^(?:none|nothing|n\/a|-|—|nothing (?:left|open)(?: .*)?)\.?$/i;
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };

// Pure. HTML -> the same line shape as Markdown: headings `# x`, list items `- x`, unchecked boxes `- [ ] x`.
export function htmlToLines(html) {
  return String(html || '')
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<h[1-6]\b[^>]*>/gi, '\n# ').replace(/<\/h[1-6]>/gi, '\n')
    .replace(/<li\b[^>]*>\s*<input\b(?![^>]*\bchecked\b)[^>]*type=["']?checkbox[^>]*>/gi, '\n- [ ] ')
    .replace(/<li\b[^>]*>\s*<input\b[^>]*\bchecked\b[^>]*>/gi, '\n- [x] ')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/(?:p|li|ul|ol|div|tr|table|section|main)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, k) => ENT[k]);
}

const clean = (s) => String(s).replace(/[*_`]+/g, '').replace(/\s+/g, ' ').trim();
const LIST_RE = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/;

// Pure. Text (Markdown or plain; HTML first through htmlToLines) -> the open items it lists, at most `max`, each cut to 140 characters.
export function openListOf(text, { max = 12 } = {}) {
  const lines = String(text || '').split('\n'), items = [];
  const add = (s) => { const c = clean(s).replace(/^\[ \]\s*/, ''); if (c && !NOTHING_RE.test(c) && items.length < max) items.push(c.slice(0, 140)); };
  let inList = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const box = /^\s*(?:[-*•]|\d+[.)])\s+\[ \]\s+(.+)$/.exec(raw);
    if (box) { add(box[1]); continue; }
    const li = LIST_RE.exec(raw);
    if (li && inList) { add(li[1]); continue; }
    // a heading (`## x`), a bold label (`**x**` / `**x:**`) or a short `x:` label, alone or with an inline item after the colon
    const h = /^(?:#{1,6}\s+(.+?)|\*\*(.+?)\*\*\s*:?\s*(.*)|([^:]{2,40}):\s*(.*))$/.exec(line);
    if (h) {
      const head = clean(h[1] ?? h[2] ?? h[4]).replace(/[:.\s]+$/, '');
      const rest = clean(h[3] ?? h[5] ?? '');
      if (HEAD_RE.test(head)) { inList = true; if (rest) add(rest); continue; }
      if (h[1] || h[2] !== undefined) { inList = false; continue; }   // another heading ends the list
    }
    if (!li) inList = false;   // a paragraph ends the list
  }
  return items;
}

// The accept_final record of a session (accepted-final.json), or null.
function acceptedOf(stateDir, session, read) {
  try { return JSON.parse(read(join(stateDir, 'accepted-final.json')))?.[session] || null; } catch { return null; }
}

// The pages a session published that still list open items -> [{ slug, title, items }]. A page updated before the session's result was
// accepted as final is not read (the accept names those items). Never throws: an unreadable page is skipped.
export function sessionPagesOpen(stateDir, session, { read = (f) => readFileSync(f, 'utf8'), pages = null } = {}) {
  if (!stateDir || !session) return [];
  const acc = acceptedOf(stateDir, session, read), accAt = acc ? Date.parse(acc.at) || 0 : 0;
  const out = [];
  for (const m of pages || listPages(stateDir)) {
    if (m.session !== session) continue;
    if (accAt && (m.updatedAt || 0) <= accAt) continue;
    let body = '';
    for (const f of ['index.html', 'index.md']) {
      const p = join(pagesDir(stateDir), m.slug, 'site', f);
      try { body = read(p); break; } catch { /* next */ }
    }
    const items = openListOf(/<[a-z][\s\S]*>/i.test(body) ? htmlToLines(body) : body);
    if (items.length) out.push({ slug: m.slug, title: m.title || m.slug, items });
  }
  return out;
}

// Pure. Reply items + page items -> the done-check's `od` shape ({ open: [...], ids: 0, list: true }) or null.
export function openListFinding(replyItems = [], pageLists = []) {
  const open = [];
  if (replyItems.length) open.push(`your reply lists as not done: ${replyItems.slice(0, 5).join('; ')}`);
  for (const p of pageLists) open.push(`your page /p/${p.slug}/ lists as not done: ${p.items.slice(0, 5).join('; ')}`);
  return open.length ? { open, ids: 0, list: true } : null;
}

export function openListMessage(f) {
  return `Status check: done means every goal of the task is reached, and ${f.open.join(' · ')}. `
    + 'Finishing one step, or answering a question in the middle of the task, is not done. Go on with those items now (autonomy by default), '
    + 'and end `done` only when none is left. If you cannot go on, the status is the true one: `running` (your work goes on), `waiting: <id>`, '
    + '`blocked: ... · need: ...`, or `failed — goal not achieved: ... · plan: ...`. If the owner moved an item out of this task, drop it from the list '
    + '(and republish the page), or record your result with POST /api/manager/accept-final/<your session> {"by":"<your session>","note":"<items>"}. One push only.';
}
