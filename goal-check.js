// Goal check (owner, 2026-11-11): agents wrote `STATUS: done` and only when the owner asked "did you reach the goal?" did they remember and keep
// working. A line that passed every earlier check: "STATUS: done — resolved bug-3fbdd970, bug-430a348e, bug-b6a0056d · closing review: docs none
// needed · leftovers bug-827764ef, bug-2f32e7a7, bug-8fc8fc0d, bug-03ccc6a7, bug-80bdcdc1 · unverified: none · bugs: none": five leftovers filed
// instead of fixed, and no statement of the goal. The gate, before a done line is accepted:
//   1. fix-first: a done line whose leftovers list 2+ filed bugs in the area the session touched (filed by it, or naming a file it changed) is
//      sent back with each bug's --why-not-fixed text: small ones are fixed now. (Leftovers that are neither none nor ids: done-check (B).)
//   2. the owner's question, once per done: "Goal as given: <goal>. Did you reach it? Quote the evidence for each part. If not, continue."
//      The next done turn is the reply: accepted only when it restates the goal and cites evidence (file, run id, screenshot, KPI number).
// At most BOUNCES_PER_DAY bounces (fix-first or a reply not accepted) per session per day, then the manager is told once. Never closes a session.
//   3. suggestions are optional (approved suggestion 3, 2026-12-06): a session that recommends something lists it under `Suggestions:`
//      in its closing turn and the Opus triage answers it (suggestion-triage.js); one that recommends nothing is not asked, not woken
//      and not held. The ledger still records what a closing turn says, so a listed item is triaged.
// The goal is captured at session start (createGoalStore; first prompt / handover line, status-honesty.js goalOf), else the task doc title.
// Used by done-check.js (codebox panes) and remote-stops.js (the Mac Stop hook). State: <state>/goal-check.json, journal goal-check.jsonl.
import { readFile, writeFile, appendFile, mkdir } from 'node:fs/promises';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { DECIDED_RULE, lastStatus, goalOf, ownTextOf, timeBoxOf, MACHINE_TEXT_RE, doneButFailedOf, markCut, CUT_MARK, proofWithoutEvidenceOf, doneWithOpenOf, verificationOf } from './status-honesty.js';
import { TESTER_PREFIX } from './tester-worker.js';
import { followUpHint } from './tasks.js';
import { leftoverItemsOf } from './done-check.js';
import { createSuggestions, answersOf, roundLineOf } from './suggestions.js';
import { CLOSING_ITEMS } from './closing-checklist.js';
import { createJsonFileCache } from './json-file-cache.js';

export const BOUNCES_PER_DAY = 2;
const DONE_KINDS = new Set(['done', 'ok', 'complete', 'completed', 'finished', 'shipped']);
const NOT_FIXABLE = new Set(['host-or-device', 'credentials', 'owner-floor']);   // a filed bug with one of these reasons is a real reason, not a leftover
const ID_RE = /\b(?:bug|idea)-[0-9a-f]{6,}\b/gi;
const unmark = (s) => String(s || '').replace(/[*`]+/g, '');

// ---- parsing ----
// Pure. The leftovers segment of a done line's closing review -> the bug / idea ids it lists ([] for none / text without ids).
export function leftoverIdsOf(text) {
  const st = lastStatus(text);
  if (!st || !DONE_KINDS.has(st.kind)) return [];
  const m = /\bleftovers?\s*:?\s+(.+?)(?=\s*[·;|]\s*(?:unverified|bugs|docs|goal|evidence)\b|\s+(?:unverified|bugs)\s*:|$)/i.exec(unmark(st.text));
  return m ? [...new Set((m[1].match(ID_RE) || []).map((x) => x.toLowerCase()))] : [];
}

// Pure. bugs: found-bug records (found-bugs.js list), touched: paths the session changed, name: the session -> the leftover ids that count:
// unresolved, not explained by a hard reason (host/device, credentials, owner floor), and in the touched area (filed by the session or naming
// a touched file / module). An id the store does not know counts: the session named it as its own leftover.
export function touchedLeftovers(ids, { bugs = [], touched = [], name = '', elsewhere = null } = {}) {
  const byId = new Map(bugs.filter((b) => b && b.id).map((b) => [String(b.id).toLowerCase(), b]));
  const keys = [...new Set(touched.flatMap((p) => { const b = basename(String(p)).replace(/\.[^.]+$/, ''); return b.length >= 4 ? [b.toLowerCase()] : []; }))];
  const out = [];
  for (const id of ids) {
    if (elsewhere?.has(id)) continue;   // another live session's claim: that work is theirs (handoff.js)
    const b = byId.get(id);
    if (!b) { out.push({ id, why: 'not in the bug store', reason: '' }); continue; }
    if (b.resolved || b.fixed || b.state === 'fixed' || b.removed) continue;
    if (NOT_FIXABLE.has(b.why)) continue;
    const hay = `${b.title || ''} ${b.endpoint || ''} ${b.repro || ''} ${b.error || ''} ${b.reason || ''}`.toLowerCase();
    const mine = name && b.session && (b.session === name || b.session.replace(/^mac[-:]/, '') === name.replace(/^mac[-:]/, ''));
    if (mine || keys.some((k) => hay.includes(k))) out.push({ id, why: b.why || 'missing', reason: String(b.reason || '').slice(0, 140), title: String(b.title || '').slice(0, 90) });
  }
  return out;
}

const STOP = new Set('the a an and or of to on in for with from by at is are was were be this that these those it its as into via per one two first then than not no our your their task owner request agent session fix make run use new old all any each only also both more most did done goal reach reached evidence quote part'.split(' '));
const words = (s) => new Set((String(s || '').toLowerCase().match(/[a-z0-9][a-z0-9_+.-]{2,}/g) || []).filter((w) => !STOP.has(w)));
// Meaning, not spelling (suggestion 2, 2026-12-05): a reply restates the goal when it shares two of the goal's meaningful words in any form
// ("summaries" for "summary", "repeated" for "duplicated"), instead of repeating three exact words. A goal of "too many duplicated summaries
// ... explain why" was rejected for naming 2 of 3 words even though it said the same thing, and the session looped (too-ping-pong-duplicated).
const GENERIC = new Set('too many much very really why explain explanation reason how what which show display check look thing things stuff issue issues problem problems need needs should could would please also again still'.split(' '));
const SYNONYM = new Map([
  ['duplicat', 'repeat'], ['duplicate', 'repeat'], ['duplicated', 'repeat'], ['duplicating', 'repeat'], ['repetition', 'repeat'],
  ['explanation', 'explain'], ['reason', 'explain'], ['reasons', 'explain'], ['why', 'explain'],
  ['shown', 'show'], ['shows', 'show'], ['display', 'show'], ['displays', 'show'], ['displayed', 'show'],
]);
// One word -> its stem. Just enough inflection folding for this harness: plurals, -ing, -ed, -es.
const stem1 = (w) => {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && w.endsWith('ing')) { const b = w.slice(0, -3); return /([b-df-hj-np-tv-z])\1$/.test(b) ? b.slice(0, -1) : b; }
  if (w.length > 4 && w.endsWith('ed')) { const b = w.slice(0, -2); return /([b-df-hj-np-tv-z])\1$/.test(b) ? b.slice(0, -1) : b; }
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
};
const canon1 = (w) => { const s = stem1(w); return SYNONYM.get(w) || SYNONYM.get(s) || s; };
// A text -> the set of its meaning words, hyphenated compounds split so "ping-pong" matches "ping-ponging".
const meaningOf = (s) => new Set((String(s || '').toLowerCase().match(/[a-z0-9][a-z0-9_+.-]{2,}/g) || [])
  .flatMap((w) => w.split(/[-_.]/)).filter((w) => w.length > 2 && !STOP.has(w)).map(canon1));
// A goal's distinctive words: generic ones that every reply may carry do not count, unless the goal has nothing else.
const salientOf = (set) => { const d = new Set([...set].filter((w) => !GENERIC.has(w))); return d.size ? d : set; };
// Evidence the owner can open or check: a URL, a file path (with a line), a run / report / integration / bug id, a commit sha, a screenshot / frame,
// a KPI number with its unit, a test count.
const EVIDENCE = [
  ['url', /https?:\/\/\S+/i],
  ['file', /(?:^|[\s(`'"])(?:[\w.-]+\/)*[\w.-]+\.(?:js|mjs|ts|tsx|py|sh|md|json|ya?ml|sql|css|html)(?::\d+)?\b/i],
  ['run id', /\b(?:int|run|report|result|job|exec|execution|deploy|t)-[0-9a-z]{6,}\b|\b(?:run|report|result|execution|job)\s*(?:id\s*)?[#:=]\s*\S{4,}/i],
  ['commit', /\b(?:commit|sha|merged as|@)\s*[0-9a-f]{7,40}\b|\b[0-9a-f]{9,40}\b/i],
  ['screenshot', /\S+\.(?:png|jpe?g|webp|gif|mp4|webm|wav|mp3)\b|\b(?:screenshot|frame|capture)\s+\S+/i],
  ['KPI number', /\b\d+(?:[.,]\d+)?\s?(?:ms|s|sec|seconds|min|%|fps|kbps|mbps|MB|GB)\b|\b\d+\s*\/\s*\d+\s+(?:tests?|pass(?:ed)?|green|ok|runs?|checks?)\b|\b(?:tests?|pass(?:ed)?)\s*[:=]?\s*\d+\s*\/\s*\d+\b/i],
];
// Pure. Drops uploaded-file paths (@/..., /home/...), bare file paths and URLs from a goal before its words are counted.
export const stripAttachments = (s) => String(s || '').replace(/@?(?:~|\/)[^\s]*|\bhttps?:\/\/\S+|\S+\.(?:png|jpe?g|webp|gif|pdf|mp4|webm|html?)\b/gi, ' ');
export function evidenceOf(text) { const t = String(text || ''); return EVIDENCE.filter(([, re]) => re.test(t)).map(([k]) => k); }

// Pure. The task's numbered parts ("1. ...", "2) ...") from the first prompt: the first list of 2..8 consecutive items starting at 1 that is
// not the cbsession preamble's own steps. Each part is its label (text before a colon, when short) or its first 120 characters.
// taskLinesOf: the same list uncut, wrapped lines joined on (the tester judges the whole line, not its label).
const PREAMBLE_STEP = /\b(?:first command|read the handover|write a short summary|then do the work|ask the owner only)\b/i;
const oneLine = (item) => unmark(item.join(' ')).replace(/\s+/g, ' ').trim();
const labelOf = (item) => { const t = unmark(item[0]).replace(/\s+/g, ' '); const c = /^(.{6,60}?):\s/.exec(t); return (c ? c[1] : t).slice(0, 120); };
// The harness's own closing checklist (closing-checklist.js) is not the session's Done-when list. A check push typed into the pane became
// the session's prompt file, and its numbered list was read as the "Done when" lines: the answer-only rule then refused (there are parts)
// and the closing check sent a plain question back for a closing review and a Verification row per checklist item (2026-12-06, session
// agents_md). The block is stripped before the list is read, and a list of checklist items is never read as one.
const CHECKLIST_BLOCK = /^[ \t]*Closing checklist \(the closing check appends this list[^\n]*\n(?:[ \t]*\d+[.)][^\n]*\n?)+/gim;
const CHECKLIST_LABELS = new Set(CLOSING_ITEMS.map((i) => labelOf([i.text])));
// Pure. The harness's checklist block (marker line and its numbered items) removed from a prompt.
export function stripHarnessChecklist(text) { return String(text || '').replace(CHECKLIST_BLOCK, ''); }
// Pure. Are these parts the harness's own checklist? Then the session has no Done-when lines.
export function isChecklistParts(parts = []) { return parts.length >= 3 && parts.every((p) => CHECKLIST_LABELS.has(String(p).trim())); }
// Pure. The session's Done-when lines, without the harness's checklist (which is not one).
export function doneWhenParts(parts = []) { return isChecklistParts(parts) ? [] : parts; }
const wraps = (line) => /^\s{2,}\S/.test(line || '') && !/^\s*(?:\(?\d+[.)]|[-*•])\s/.test(line);
// A line that bundles several numbered parts is judged as one, so a failure of any part reads as that line's number (T-261130-85569a,
// 2026-11-30). Pure. -> how many parts: (1) (2).., or 1) 2).. / 1. 2.. at the start or after punctuation, in turn from 1.
function partsIn(line) {
  const after = '(?:^|[.;:!?,|/\\]]\\s+)';
  return Math.max(...[(n) => `\\(${n}\\)`, (n) => `${after}${n}\\)`, (n) => `${after}${n}\\.`].map((marker) => {
    let rest = String(line || ''), n = 0;
    for (;;) {
      const m = new RegExp(`${marker(n + 1)}\\s+(?=\\S)`).exec(rest);
      if (!m) return n;
      rest = rest.slice(m.index + m[0].length); n++;
    }
  }));
}
// Pure. The warning said when a task is opened with such a line; '' when there is none.
export function bundleWarning(lines = []) {
  const found = lines.map((l, i) => [i + 1, partsIn(l)]).filter(([, parts]) => parts > 1);
  if (!found.length) return '';
  return `Warning: ${found.map(([n, parts]) => `"Done when" line ${n} bundles ${parts} numbered parts`).join('; ')}. A line is checked as one, so a failure of any part reads as that line: `
    + 'put one part on each line when writing the list; on a list already recorded, name the part in that line\'s result.';
}
export const taskPartsOf = (prompt) => listOf(prompt).map(labelOf);
export const taskLinesOf = (prompt) => listOf(prompt).map((i) => markCut(oneLine(i), 2000));
// A goal stored before `lines` was kept: they come from the first of its prompts that gives the very same labels. A suggestions round has no
// prompt on disk: each line is rebuilt from the ledger item that gives its label (two different matches: keep the label). Else the labels.
export function fullLinesOf(entry, texts = [], items = []) {
  const parts = entry?.parts || [];
  if (entry?.lines?.length === parts.length) return entry.lines;
  for (const t of texts) if (parts.length && JSON.stringify(taskPartsOf(t)) === JSON.stringify(parts)) return taskLinesOf(t);
  // a label that filled its 120 characters was most likely cut: when it stands in for the line, say so
  const asLine = (p) => (p.length >= 120 ? `${p}${CUT_MARK}` : p);
  if (entry?.source !== 'suggestions') return parts.map(asLine);
  return parts.map((p) => {
    const found = new Set(items.map(roundLineOf).filter((l) => labelOf([l]) === p).map((l) => oneLine([l])));
    return found.size === 1 ? markCut([...found][0], 2000) : asLine(p);
  });
}
// A goal stored while the limit was 300 was cut there without a word (tester briefs stopped at "live check's first run skip sel"). The lost
// words are gone and the stored text is the goal check's key, so it is not rewritten: the tester brief gets it marked.
export const OLD_GOAL_MAX = 300;
export const OLD_GOAL_UNTIL = '2026-11-30T08:00:00Z';   // the longer limit was live before this
export const quotedGoalOf = (entry) => {
  const g = String(entry?.goal || '');
  return g.length === OLD_GOAL_MAX && String(entry?.at || '') < OLD_GOAL_UNTIL ? `${g}${CUT_MARK}` : g;
};
// A whole list written on one line ("1. a. 2. b. 3. c") was stored as one item, so a tester could not pass or reopen a part (2026-11-30).
// Split only at the next number in turn, in the first one's style, after punctuation: "move to phase 2. Then" stays whole.
function splitInline(text) {
  const first = /^(\(?)1([.)])\s+/.exec(text);
  if (!first) return null;
  const items = [];
  let rest = text.slice(first[0].length);
  for (let n = 2; n <= 8; n++) {
    const m = new RegExp(`(?<=[.;!?,:|/)\\]])\\s+${first[1] ? '\\(' : ''}${n}\\${first[2]}\\s+(?=\\S)`).exec(rest);
    if (!m) break;
    items.push([rest.slice(0, m.index).replace(/\s*[|/]$/, '')]);
    rest = rest.slice(m.index + m[0].length);
  }
  return items.length ? [...items, [rest]] : null;
}
// the list's items, each as its first line plus the indented lines that wrap it
const DONE_WHEN_LINE = /^\s*(?:[*_#>\s-]*)done[ -]when\b[^:]*:/i;
// Pure. Does this text carry a `Done when:` block? A brief does; a message the owner typed with a numbered list in it does not.
export const hasDoneWhen = (prompt) => stripHarnessChecklist(prompt).split('\n').some((l) => DONE_WHEN_LINE.test(l));
function listOf(prompt) {
  const lines = stripHarnessChecklist(prompt).split('\n');
  // a `Done when:` block wins (harness-done-honest 2026-11-11): its numbered or bulleted items are the parts, each judged on its own evidence
  const dw = lines.findIndex((l) => DONE_WHEN_LINE.test(l));
  if (dw >= 0) {
    const items = [];
    const inline = lines[dw].replace(/^[^:]*:\s*/, '').trim();
    if (inline) items.push([inline]);
    let firstRaw = inline;   // the first item with its number, for splitInline
    for (let j = dw + 1; j < lines.length && items.length < 8; j++) {
      const m = /^\s*(?:\(?\d+[.)]|[-*•])\s+(.+)$/.exec(lines[j]);
      if (m) { if (!items.length) firstRaw = lines[j].trim().replace(/^[-*•]\s+/, ''); items.push([m[1].trim()]); } else if (!lines[j].trim() && items.length) break; else if (items.length && wraps(lines[j])) items.at(-1).push(lines[j].trim()); else if (lines[j].trim() && !/^\s{2,}\S/.test(lines[j])) { if (items.length) break; }
    }
    if (items.length === 1) return splitInline(unmark([firstRaw, ...items[0].slice(1)].join(' ')).trim()) || items;
    if (items.length) return items;
  }
  const verRows = verificationRows(lines);
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*\(?1[.)]\s+\S/.test(lines[i])) continue;
    const items = [];
    for (let j = i, n = 1; j < lines.length && items.length < 8; j++) {
      const m = new RegExp(`^\\s*\\(?${n}[.)]\\s+(.+)$`).exec(lines[j]);
      if (m) { items.push([m[1].trim()]); n++; continue; }
      if (/^\s*\(?\d+[.)]\s/.test(lines[j]) || (!lines[j].trim() && !/^\s+\S|^\s*\(?\d+[.)]\s/.test(lines[j + 1] || ''))) break;   // another list, or the list ended
      if (items.length && wraps(lines[j])) items.at(-1).push(lines[j].trim());
    }
    if (items.length < 2 || items.some((x) => PREAMBLE_STEP.test(x[0]))) continue;
    if (isChecklistParts(items.map((x) => labelOf(x)))) continue;   // the harness's own checklist is not a Done-when list
    if (verRows.has(i)) continue;   // the rows of a Verification block are results, not requirements (suggestion 6)
    // a list followed by a STATUS line is a pasted agent reply (owner 2026-12-14: "1. Baseline 2. Checklist" quoted from an
    // earlier session became the Done-when list of a harness question and bounced its done)
    if (lines.slice(i + 1).some((l) => /^\W*STATUS:\s*(?:done|running|waiting|needs-|blocked|failed)\b/i.test(l.trim()))) continue;
    if (items.every((x) => VERDICT_ROW.test(String(x[0] || '').trim()))) continue;   // a list of verdicts is a result list
    return items;
  }
  return [];
}
// A result row of the harness's own vocabulary: "<n>. pass — <evidence>", "<n>. not checked — ...".
const VERDICT_ROW = /^(?:pass|fail|not checked|reopen|found-bug)\s*(?:—|–|-|\:)\s+\S/i;
// The line indexes of the numbered rows under a `Verification:` heading. That block answers the list; it never is the list
// (2026-12-03, suggestion 6: a session that started from another session's closing text took its three result rows as its own
// "Done when" lines, and the done check judged it against them).
function verificationRows(lines) {
  const out = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*(?:[*_#>\s-]*)verification\b[^:]*:/i.test(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && !lines[j].trim()) j++;   // the heading is often followed by a blank line
    for (; j < lines.length; j++) {
      const l = lines[j];
      if (/^\s*(?:\(?\d+[.)]|[-*•])\s+\S/.test(l)) { out.add(j); continue; }
      if (!l.trim()) break;                               // the block ends at a blank line after its first row
      if (/^\s{2,}\S/.test(l) && out.size) continue;       // a row that wraps on the next line
      break;
    }
  }
  return out;
}
// Pure. For each part, a line of the reply that names it (its number, or 2 of its words) and carries evidence. -> [{ n, part }] without evidence.
export function partsWithoutEvidence(text, parts = []) {
  const lines = unmark(text).split(/\n|;\s+/).map((l) => l.trim()).filter(Boolean);
  const out = [];
  parts.forEach((part, i) => {
    const pw = words(part), need = Math.min(2, pw.size);
    const num = new RegExp(`^(?:[-*•]\\s*)?(?:part\\s*)?\\(?${i + 1}[.):]\\s`, 'i');
    const ok = lines.some((l) => { if (!evidenceOf(l).length) return false; if (num.test(l)) return true; let h = 0; for (const w of words(l)) if (pw.has(w)) h++; return need > 0 && h >= need; });
    if (!ok) out.push({ n: i + 1, part });
  });
  return out;
}

const NOT_REACHED = /\b(?:not (?:yet )?(?:achieved|reached|met|done|built|fixed|verified)|partially|only partly|still (?:open|missing|failing)|did(?: not|n'?t) (?:reach|achieve)|goal not\b)/i;
// A verdict the reply gives itself on a row: "Part 1 — the file was read: pass, <evidence>", "1. pass — <evidence>".
const ROW_VERDICT = /(?:^|[:—–-]\s*|^\s*(?:[-*•]\s*)?\(?\d+[.)]\s+)(pass|fail|not checked)\s*(?:[,:;—–-]|$)/i;
// Pure. Does the reply itself say the goal is not reached? -> { phrase, line } | null.
// The reply's own verdict rows are the claim (2026-12-06, session modelB: a read-and-explain task was sent back twice because its
// reply quoted the handover, "the goal is NOT reached", then wrote "an on-screen proof is still missing" about the device): when
// every row says pass, a phrase in the prose describes the subject, not the result; a fail / not checked row is the answer.
// Without rows, the first line with a not-reached phrase is returned whole, so the session rewords one line, not the reply.
export function notReachedOf(text) {
  const lines = String(text || '').replace(/\bgoal not achieved\b(?=[^.]*\bif not\b)/i, '').split('\n').map((l) => l.trim()).filter(Boolean);
  const rows = lines.map((l) => [l, ROW_VERDICT.exec(l)?.[1]?.toLowerCase()]).filter(([, v]) => v);
  const bad = rows.find(([, v]) => v !== 'pass');
  if (bad) return { phrase: bad[1], line: bad[0] };
  if (rows.length) return null;
  for (const l of lines) { const m = NOT_REACHED.exec(l); if (m) return { phrase: m[0], line: l }; }
  return null;
}
// Pure. A goal that asks for an answer, not for a change: a question, or "read X and explain". With no file changed there is nothing
// to prove part by part: the answer is the result (2026-12-06: "is the board able to ...", "why 17M tokens ... explain", "read the
// handover and explain if you understood" each got the goal question, and two of them two rejected replies, to restate a text answer).
// A goal with a work verb is never one; a goal too short to judge ("read") is one only because the gate also needs no file changed
// and no commit or integration id in the reply.
const WORK_VERB = /\b(?:fix|implement|build|add|create|change|update|deploy|ship|remove|delete|make|write|refactor|install|migrate|restyle|rename|move|merge|commit|push|improve|redo|set ?up|configure|publish|run|test|debug|repair|replace|clean|tackle|continue|finish|resume)\b/i;
const ASKS = /^(?:is|are|was|were|can|could|does|do|did|why|what|how|which|who|where|should|would|will|has|have)\b|\?\s*$|\b(?:explain|summari[sz]e|describe|tell me|did you understand|what do you think)\b/i;
export function answerOnlyGoal(goal) {
  const whole = String(goal || '').replace(/\s+/g, ' ').trim(), t = stripAttachments(goal).replace(/\s+/g, ' ').trim();
  if (!t || WORK_VERB.test(t)) return false;
  return ASKS.test(t) || (t === whole && words(t).size < 2);   // a goal that is only a path or a link points at a task doc: judged as work
}
// Pure. A closing turn that only answers: the goal asks for an answer (answerOnlyGoal), the task has no Done-when parts, and the
// reply cites no commit or integration id. Such a turn owes no Summary, no Verification and no closing review (suggestion 1,
// session harness-ping, 2026-12-06): the answer is the result, and writing it twice costs a turn. Read by done-check.js (C, R)
// and by the Stop hook (scripts/closing-guard-hook.js), so the three never disagree on which turns may end bare.
// prompt (owner 2026-12-06, "for each question i ask i get polluted by summarize"): the owner's message that started THIS turn. When it is
// known it decides, not the session's stored goal: a question asked inside a work session (a goal with Done-when parts) is still a question.
export function answerOnlyTurnOf(text, entry = null, prompt = null) {
  if (evidenceOf(text).some((k) => k === 'commit' || k === 'run id')) return false;   // a reply that reports work keeps the full block
  if (typeof prompt === 'string' && prompt.trim()) return answerOnlyPrompt(prompt);
  if (doneWhenParts(entry?.parts || []).length) return false;
  return answerOnlyGoal(entry?.goal || '');
}
// Pure. The owner's message of one turn asks for an answer: a question (a question word at the start, a closing "?", or a clause like
// "where in the harness do we", "how to make it better") with no order to do work: a work verb at the start, after a sentence break or
// after "and" ("why is it red? fix it", "explain it and update the doc") makes it work. A Done-when block is work. A notice the harness
// typed (harnessNoticeOf) is not the owner's message: never answer-only here (closingGap gives it its own short form).
const IMPERATIVE = new RegExp(`(?:^|[.?!;:]\\s*|,\\s*(?:then\\s+|and\\s+)?|\\band\\s+|\\bthen\\s+)(?:please\\s+|now\\s+|just\\s+)?${WORK_VERB.source}`, 'i');
const QUESTION_CLAUSE = /\b(?:where|how|why|what|which|who|when)\b(?:\s+\S+){0,5}?\s+(?:is|are|was|were|do|does|did|can|could|should|would|will|to)\b/i;
export function answerOnlyPrompt(prompt) {
  const t = stripAttachments(prompt).replace(/\s+/g, ' ').trim();
  if (!t || harnessNoticeOf(t) || /\bdone when\b/i.test(t) || IMPERATIVE.test(t)) return false;
  return ASKS.test(t) || QUESTION_CLAUSE.test(t);
}
// Pure. The turn only answered the owner's question (stream-wall-live-50-channels, 2026-12-16: "did we start other walls?" answered "No, not
// started" was told its goal was not achieved, then asked the goal of an earlier task). Stricter than answerOnlyPrompt: "can we have 50
// channels" and "could you ..." are orders in question form, and a done line on those is still held to its goal.
const ORDER_QUESTION = /(?:^|[.?!;:,]\s*)(?:please\s+)?(?:can|could|would|will)\s+(?:you|we|i)\b|\bi (?:want|need|would like|expect)\b|\blet'?s\b/i;
export const plainAnswerTurnOf = (text, prompt) => typeof prompt === 'string' && answerOnlyPrompt(prompt) && !ORDER_QUESTION.test(stripAttachments(prompt)) && answerOnlyTurnOf(text, null, prompt);
// Pure. A short reply to a harness notice (a lane result, a judge's guidance) ends bare (owner 2026-12-06): the closing block was given on
// the turn before, so a `done` line and at most 3 lines of prose answer it. A reply to a judge that cites a commit or a run id reports
// new work and keeps the full block; a lane result's own sha does not count. Only `done`: a failed deploy or a return keeps the block.
export const NOTICE_PROSE_LINES = 3;
export function noticeShortReplyOf(text, prompt, prevStatus = '') {
  if (!harnessNoticeOf(prompt)) return false;
  const rows = String(text || '').split('\n'), at = rows.findLastIndex((l) => /^\W*STATUS:/i.test(l.trim()));
  if (at < 0) return false;
  if (rows.slice(0, at).filter((l) => l.trim()).length > NOTICE_PROSE_LINES) return false;
  if (!/^\W*STATUS:\s*done\b/i.test(rows[at].trim()) && !unchangedAfterRoutine(rows[at], prompt, prevStatus)) return false;
  return !/^\s*\[ghosty\b/i.test(prompt) || !evidenceOf(rows.slice(0, at).join('\n')).some((k) => k === 'commit' || k === 'run id');
}
// 2026-12-09 (vpt-player4-1080p30): a session that closed on `STATUS: failed` answered a routine lane result in two lines. The rule above
// bounced it (only `done` ended bare), so it rewrote the whole Summary / Verification block it had just given. That happened twice.
// A reply to a ROUTINE lane result (merged, nothing new, marked landed; not CI red, a failed deploy, a return or a NOT-live deploy) may also
// end bare when its STATUS line restates the previous closing: the same word and the same headline (the text before the first ` · `).
// A changed status, or a lane result with bad news, still owes the block. `waiting: integration <id>` repeats only for another request's notice.
const ROUTINE_LANE = /^\s*Integration\s+int-[\w-]+\s*:\s*(?:merged\b|nothing new\b|marked landed\b)/i;
const LANE_BAD_NEWS = /\b(?:CI is red|deploy failed|returned|NOT applied|NOT live)\b/i;
const REPEATABLE = new Set(['failed', 'blocked', 'needs-owner', 'needs-manager']);
const statusHead = (line) => { const m = /^\W*STATUS:\s*([\w-]+)\b(.*)$/i.exec(String(line || '').trim()); return m ? { kind: m[1].toLowerCase(), head: m[2].split(/\s+·\s+/)[0].replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase() } : null; };
export function unchangedAfterRoutine(line, prompt, prevStatus) {
  const p = String(prompt || '');
  if (!ROUTINE_LANE.test(p) || LANE_BAD_NEWS.test(p.split('\n')[0])) return false;
  const a = statusHead(line), b = statusHead(prevStatus);
  if (!a || !b || a.kind !== b.kind || !a.head || a.head !== b.head) return false;
  if (REPEATABLE.has(a.kind)) return true;
  // 2026-12-14 (review-task-323-phase2): a session on `waiting: integration <B>` got the routine merge of its earlier request <A> and was
  // bounced into a second full block (ping-pong). Restating that waiting line is fine while the notice is about another request;
  // the merge of <B> itself must move it to `done`.
  const waitId = a.kind === 'waiting' && /^:?\s*integration\s+(int-[\w-]+)/i.exec(a.head)?.[1];
  const noticeId = /^\s*Integration\s+(int-[\w-]+)/i.exec(p)?.[1];
  return !!waitId && !!noticeId && waitId.toLowerCase() !== noticeId.toLowerCase();
}
// Pure. The turn may end bare (no Summary, no Verification, no closing-review fields): an answer-only turn or a short reply to a notice.
// The one test the Stop hook and the done check share.
// A reply to the harness's own "Goal check:" / "Status check:" push is judged by that check, which owns its shape (goal restated,
// evidence, STATUS): asking it for a fresh Summary / Verification block too was a second bounce on a ~100k context (token audit 2026-12-13).
export const checkReplyOf = (prompt) => /^\s*(?:Goal|Status) check:/i.test(String(prompt || ''));
export const bareTurnOf = (text, entry = null, prompt = null, prevStatus = '') => answerOnlyTurnOf(text, entry, prompt) || noticeShortReplyOf(text, prompt, prevStatus) || checkReplyOf(prompt);
// Pure. A message the harness typed into the pane, not the owner's: a lane result ("Integration int-…: merged …") or a ghosty judge /
// rules notice ("[ghosty over-cap judge (guidance)] …").
export const harnessNoticeOf = (prompt) => /^\s*(?:\[ghosty\b|Integration\s+int-[\w-]+\s*:)/i.test(String(prompt || ''));
// The synthetic Done-when line cbsession writes for a question or a read-and-explain prompt (scripts/cbsession): it is the
// answer itself, not a part of work to prove.
const ANSWER_AUTO_PART = /^The question is answered in the reply itself\b/i;
// Pure. A reply that only answers, including one cbsession gave that synthetic Done-when row (answerOnlyTurnOf refuses any part,
// so it is false there). Used to accept an explanatory note after `none` in the closing review (suggestion 3, session
// harness-ping, 2026-12-06). Never used to let a work turn end bare.
export function answersOnlyOf(text, entry = null) {
  if (!answerOnlyGoal(entry?.goal || '')) return false;
  if ((entry?.parts || []).some((p) => !ANSWER_AUTO_PART.test(String(p).trim()))) return false;
  return !evidenceOf(text).some((k) => k === 'commit' || k === 'run id');
}
// Pure. text: the reply turn (closing text), goal: the goal as given ('' when none was recorded) -> { ok, restated, evidence: [kinds], missing: [..] }.
// Restated: the reply states the goal ("Goal as given: ...", "Goal: ...") or shares two of the goal's meaningful words, in any form or common
// synonym (meaning, not a count of exact words).
// parts: the task's numbered parts (taskPartsOf); each needs its own line with evidence.
export function goalReplyOf(text, goal = '', parts = []) {
  const t = unmark(text);
  // an attached file or a link is not words to restate: "@/home/.../uploads/...-Screenshot_....png" alone made every reply fail
  // ("names 0 of the goal's words, 3 needed", 4 sessions looped 3-4 times, 2026-11-24/25). A goal that is only attachments
  // and links is restated by any reply that gives evidence.
  const goalText = stripAttachments(goal), onlyAttachments = !words(goalText).size && words(goal).size > 0;
  const gw = salientOf(meaningOf(goalText)), tw = meaningOf(t);
  let hit = 0; for (const w of gw) if (tw.has(w)) hit++;
  const need = Math.min(2, gw.size);   // two meaningful words, whatever their form: a count of exact words rejected correct restatements
  const evidence = evidenceOf(t);
  const noPart = evidence.length ? partsWithoutEvidence(text, parts) : [];
  // with parts, the reply is judged on evidence per part: a reply that gives one per part restates the goal by doing so
  const restated = (onlyAttachments && evidence.length > 0) || (parts.length && evidence.length && !noPart.length) || /\bgoal(?: as given)?\s*[:=]\s*(?!achieved\b)\S+(?:\s+\S+){1,}/i.test(t) || (gw.size ? hit >= need : false);
  const notReached = notReachedOf(t);
  const missing = [];
  if (!restated) missing.push(gw.size ? 'a restatement of the goal in your own words (say what it asked, not a copy of its exact words)' : 'a restatement of the goal ("Goal: ...")');
  if (!evidence.length) missing.push('evidence for each part (a file path, run / integration id, commit, screenshot or KPI number)');
  if (noPart.length) missing.push(`evidence for part ${noPart.map((p) => `${p.n} (${p.part.slice(0, 60)})`).join(', ')}: one line per part, with its file / run id / screenshot / KPI number`);
  if (notReached) missing.push(`the goal reached: your reply says "${notReached.phrase}" in the line "${markCut(notReached.line, 140)}" (if that line is about your own result, finish the work or end \`failed\`; if it only describes what you read or found, give each part a \`pass | fail | not checked\` row or reword that one line, and resend the rest unchanged)`);
  return { ok: !missing.length, restated, evidence, missing, partsMissing: noPart.map((p) => p.n) };
}

// Pure. Goal met, nothing in the line says otherwise: a done the goal check accepts. (The callers also hold back a done that
// any of their own checks bounced.)
export function reflectionEligible(text, { goal = '', parts = [], elsewhere = null, tester = null } = {}) {
  const st = lastStatus(text);
  if (!st || !DONE_KINDS.has(st.kind)) return false;
  if (tester && !tester.ok) return false;
  if ((!tester && doneButFailedOf(text, goal)) || doneWithOpenOf(text, { elsewhere, answerOnly: answersOnlyOf(text, { goal, parts }) }) || leftoverItemsOf(text).length || proofWithoutEvidenceOf(text)) return false;
  const v = tester ? null : verificationOf(text, parts);
  return !v || v.ok;
}

// ---- messages ----
export function goalQuestion(goal, parts = []) {
  return (`Goal check: ${goal ? `Goal as given: "${goal.slice(0, 240)}".` : 'No goal was recorded for this session: state it from your first prompt or task doc.'}${parts.length ? ` Parts: ${parts.map((p, i) => `${i + 1}. ${p.slice(0, 80)}`).join(' ')}.` : ''} Did you reach it? `
    + 'Quote the evidence for each part (file:line, test run, integration id, commit, report link, screenshot, KPI number). If not, continue the work now. '
    + 'Reply by restating the goal, one line per part with its evidence, then your STATUS line (done only when every part is reached; else failed / blocked / waiting).');
}
export function replyBounceMessage(goal, r) {
  return (`Goal check: your reply is not accepted, it lacks ${r.missing.join('; ')}. ${goal ? `Goal as given: "${goal.slice(0, 240)}". ` : ''}`
    + 'Continue the work until each part is reached, then restate the goal with the evidence for each part. If it cannot be reached, end with `STATUS: failed — goal not achieved: <why> · tried: <list>`.');
}
export function fixFirstMessage(items) {
  const list = items.slice(0, 6).map((b) => `${b.id} (why-not-fixed: ${b.why}${b.reason ? ` — "${b.reason}"` : ''}${b.title ? `; ${b.title}` : ''})`).join('; ');
  return (`Goal check: your done line lists ${items.length} filed leftovers in the area you touched: ${list}. Fix-first rule (AGENTS.md): a bug you found in your own area `
    + 'is fixed now when it is small and you have the repro; run `found-bug --claim <id>`, fix it in your worktree, ship it with `integrate request`, then `found-bug --resolve <id> --commit <sha|integration id>`. '
    + 'Keep a bug filed only when its --why-not-fixed reason really holds (large, another host / device / credentials, owner floor, a live session\'s task): say why per bug. Then rewrite the done line. '
    + DECIDED_RULE);
}

// Suggestions were approved (by the owner, or the manager for its own session): they are a new task with its own goal and Done-when lines, so its done gets its own goal check.
export async function approvedRound({ goals, gate, ledger, name, approved }) {
  if (!approved?.length) return null;
  const list = approved.slice(0, 8);
  // Where this round starts (proof-risk.js ofThisRound): when the round before it was closed (its done accepted). A round that was never closed
  // keeps its own start, so a second approval mid-round moves nothing; no known start stays none (the done check then looks at everything).
  const prev = goals.get(name);
  const since = (prev && await gate.closedAt(name, prev.goal)) || prev?.since || null;
  goals.forget(name);
  const entry = goals.capture(name, `Goal: build the approved improvement suggestions (${list.map((i) => i.n).join(', ')}): ${list.map((i) => String(i.text || '').replace(/\s+/g, ' ')).join(' / ')}\nDone when:\n${list.map((i, k) => `${k + 1}. ${roundLineOf(i)}`).join('\n')}`, 'suggestions', { since });
  await gate.drop(name);
  ledger.newRound(name, list.map((i) => i.n));
  return entry;
}

// Pure. The round's recorded "Done when" list as the approval message carries it. A tester wrote three lines of its own over a recorded
// list of one it had never been shown, and its done line was sent back (2026-11-30).
export function roundListText(entry) {
  const lines = entry?.lines || [];
  if (!lines.length) return '';
  const warning = bundleWarning(lines);
  return `${warning ? `${warning} ` : ''}This round's "Done when" list is already recorded (${lines.length} line(s)). Open with exactly these, same numbers, and give one Verification row per line; your own checks go into a row's evidence, not into new lines. Write "suggestion <its number>" in the commit message of each item's work, so its tester is shown the right merge: ${lines.map((l, i) => `${i + 1}. ${markCut(l, 160)}`).join(' | ')}`;
}

// Pure. The messages that start an approved round (suggestion-triage.js sessionMessage / reconsideredMessage, server.js answerParkedItem) and the
// list alone (the follow-up to an owner's or manager's typed yes) must carry roundListText. The actions log keeps only a message's first 200
// characters and the list comes last, so each send line records it (tester-e9538e9d11 suggestion 7, 2026-11-30).
const ROUND_MSG_RE = /^\s*(?:Your improvement suggestions were triaged by [\s\S]*?\bYES, build now:|The (?:owner|manager) approved your suggestion \d+ \(it was parked|A second review approved your parked improvement suggestion)/;
const ROUND_HEAD_RE = /This round's "Done when" list is already recorded \((\d+) line\(s\)\)/;
// -> {} (no list expected, none there) | { checklist: true, checklistLines: n } | { checklist: false } (missing, or not all its lines are there)
export function checklistFields(text) {
  const t = String(text || ''), head = ROUND_HEAD_RE.exec(t);
  if (!head) return ROUND_MSG_RE.test(t) ? { checklist: false } : {};
  const n = Number(head[1]), rest = t.slice(head.index + head[0].length);
  let at = 0;
  for (let k = 1; k <= n; k++) {
    const m = new RegExp(`${k === 1 ? ': ' : ' \\| '}${k}\\. `).exec(rest.slice(at));
    if (!m) return { checklist: false };
    at += m.index + m[0].length;
  }
  return { checklist: true, checklistLines: n };
}

// Pure. Is this prompt a task a goal check can quote? Not a command, a yes / no, or a few words of steering ("continue", "ok do it").
export function worthAGoal(text) {
  const t = String(text || '').trim();
  return t.length >= 25 && !/^[/!#]/.test(t) && !MACHINE_TEXT_RE.test(t) && t.split(/\s+/).length >= 5 && !answersOf(t, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
}

// A brief that takes over a reopened task names it on a line of its own (`cbsession -R T-id` writes it): the new session keeps that id.
export const REOPENS_LINE_RE = /^[ \t]*Reopens task:[ \t]*(T-\d{6}-[0-9a-f]{6})[ \t]*$/m;
export const reopensOf = (prompt) => String(prompt || '').match(REOPENS_LINE_RE)?.[1] || null;

// ---- the goal store: captured at session start ----
// <state>/goals.json { "<session>": { goal, source, at } }. The first capture wins unless the later one is explicit (`Goal:` line).
// onTask(name, entry): the session got a task id, new or taken over (Harness v2 step 1, tasks.js). taskIds() false: no new id.
// isReopened(task): the task has an open reopen; only then is a `Reopens task:` line followed (an id quoted or already closed gets a new one).
export function createGoalStore({ stateDir, now = Date.now, newTask = null, onTask = () => {}, taskIds = () => true, isReopened = () => false } = {}) {
  const file = join(stateDir, 'goals.json');
  // parsed again only when the file changed (json-file-cache.js; it was ~5 parses a second of ~300 KB); load() is a copy the writers may change
  const cache = createJsonFileCache(file, { clone: false });
  const peek = () => { try { return cache.peek() || {}; } catch { return {}; } };
  const load = () => structuredClone(peek());
  return {
    file,
    // every reader (the Verification-row check, remote stops, partsOf) gets the Done-when list without the harness's own checklist:
    // an entry stored before the fix kept the checklist as its parts and still asked a plain question for 6 rows (2026-12-06, agents_md)
    get: (name) => { const e = peek()[name]; if (!e) return null; const c = structuredClone(e); if (isChecklistParts(c.parts || [])) { c.parts = []; c.lines = []; } return c; },
    // prompt: the first prompt / handover text. -> the stored entry or null.
    // goalOnly: no Done-when parts from it (a prompt typed mid-session is not a brief: its numbered lines must not demand a Verification block)
    capture(name, prompt, source = 'prompt', { goalOnly = false, since = null } = {}) {
      if (!name || !prompt) return null;
      const goal = goalOf(prompt);
      if (!goal) return null;
      const all = load(), prev = all[name];
      const own = ownTextOf(prompt), explicit = /^\s*(?:[*_#>\s]*)goal\s*:/im.test(own);
      if (prev && !MACHINE_TEXT_RE.test(String(prev.goal || '')) && !(explicit && !prev.explicit)) return prev;   // a stored machine message is replaced by the first real prompt
      // the same goal text replacing a machine message keeps its task; another goal is another task
      const named = taskIds() ? reopensOf(prompt) : null, kept = named && isReopened(named) ? named : null;
      const task = kept || (newTask && taskIds() ? (prev?.task && prev.goal === goal ? prev.task : newTask(now())) : (prev?.goal === goal ? prev?.task : undefined));
      // A bare numbered list is the Done-when list only in a written brief (a `Goal:` line or a `Done when:` block). In a message the
      // owner typed it is material: five ideas pasted with "review this" became five rows that each had to `pass`, and the closing
      // check sent a finished turn back for work nobody asked for (session vpt-rock3-latency-hevc, 2026-12-11).
      const listed = !goalOnly && (explicit || hasDoneWhen(own));
      all[name] = { goal, parts: listed ? taskPartsOf(own) : [], lines: listed ? taskLinesOf(own) : [], timeBoxMs: goalOnly ? null : timeBoxOf(own), source, explicit, at: new Date(now()).toISOString(), ...(since ? { since } : {}), ...(task ? { task } : {}) };
      const warning = bundleWarning(all[name].lines);
      if (warning) all[name].warning = warning;
      const keys = Object.keys(all);
      for (const k of keys.slice(0, Math.max(0, keys.length - 2000))) delete all[k];   // bounded
      try { mkdirSync(stateDir, { recursive: true }); writeFileSync(file, JSON.stringify(all)); } catch { /* best effort */ }
      if (task && task !== prev?.task) { try { onTask(name, all[name]); } catch { /* best effort */ } }
      return all[name];
    },
    // the session's task id; a goal captured before task ids existed gets one now (null: no goal, or ids switched off)
    taskOf(name) {
      const all = load(), e = all[name];
      if (!e?.goal) return null;
      if (e.task) return e.task;
      if (!newTask || !taskIds()) return null;
      e.task = newTask(now());
      try { writeFileSync(file, JSON.stringify(all)); } catch { return null; }
      try { onTask(name, e); } catch { /* best effort */ }
      return e.task;
    },
    forget(name) { const all = load(); if (all[name]) { delete all[name]; try { writeFileSync(file, JSON.stringify(all)); } catch {} } },
  };
}

// ---- the gate (stateful) ----
// session: { name, text, doneAt?, remote?, canAnswer?, verified? (every Done-when row passes: the goal question is skipped) }. goalOf(name) -> goal text; bugsOf() -> found-bug records; touchedOf(session) -> paths.
// evaluate() -> null (nothing to say) | { kind: 'ask'|'fix-first'|'reply-rejected'|'accepted'|'capped', message?, goal, ... }. It never sends:
// the caller sends `message` and then calls sent(name, decision) so the state counts it (a failed send is not counted).
// Harness v2 step 3: the message for a done line on a reopened task
export function reopenedMessage(ro) {
  return `Task ${ro.task} was reopened at ${String(ro.at).slice(0, 16)}Z: ${ro.cause}${ro.detail ? ` (${ro.detail})` : ''}${ro.request ? `, request ${ro.request}` : ''}. `
    + 'A done line is not accepted until a later deploy of the fix is proven live (node scripts/task.js ' + ro.task + '). Fix it on your branch, integrate request it again, '
    + 'and end on the true word (running / waiting / failed with cause and plan) meanwhile. ' + followUpHint(ro.task);
}

export function createGoalGate({ stateDir, goalOf: goalFor = async () => '', partsOf = async () => [], bugsOf = async () => [], touchedOf = async () => [], record = async () => {}, suggestions: ledgerGiven = null, reflectMode = () => 'live', elsewhereOf = () => new Set(), onDone = () => {}, reopenedOf = () => null, exchangeOf = async () => null, now = Date.now, mode = () => 'live', log = console } = {}) {
  const stFile = join(stateDir, 'goal-check.json');
  const journal = join(stateDir, 'goal-check.jsonl');
  let st = null;
  const born = now();
  const ledger = ledgerGiven || createSuggestions({ stateDir, now, log, active: () => reflectMode() === 'live' && mode() === 'live' });
  async function load() { if (st) return st; let read; try { read = JSON.parse(await readFile(stFile, 'utf8')); } catch { read = {}; } if (!st) { st = read; st.s ||= {}; st.reflectSince ||= born; } return st; }
  async function save() { try { await mkdir(stateDir, { recursive: true }); await writeFile(stFile, JSON.stringify(st)); } catch (e) { log.error?.('[goal-check] save', e.message); } }
  async function note(e) { try { await appendFile(journal, JSON.stringify({ at: new Date(now()).toISOString(), ...e }) + '\n'); } catch {} }
  const day = () => new Date(now()).toISOString().slice(0, 10);
  const textSigOf = (text) => createHash('sha1').update(String(text || '').replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 12);
  const sigOf = (text) => createHash('sha1').update(lastStatus(text)?.line || '').digest('hex').slice(0, 12);

  // Open suggestions no longer hold a done (approved suggestion 3, 2026-12-06): the ledger still observes every done text
  // (evaluate below) and suggestion-triage's sweep answers a list that is present. Nothing to ask, nothing to block.

  async function evaluate(s) {
    if (mode() === 'off') return null;
    const ls = lastStatus(s.text);
    if (!ls || !DONE_KINDS.has(ls.kind)) return null;
    try { onDone(s.name, ls); } catch { /* the task record is best effort (tasks.js dedupes the same line) */ }
    await load();
    ledger.observe(s.name, s.text, { at: s.doneAt || null });
    const e = (st.s[s.name] ||= {});
    const sig = sigOf(s.text);
    // Harness v2 step 3: a task reopened by a failed post-deploy check takes no done line until a later deploy is proven live
    let ro = null; try { ro = reopenedOf(s.name); } catch { ro = null; }
    if (ro) {
      const reopenKey = `${sig}|${ro.at}`;
      if (e.reopenTold === reopenKey) return null;
      return { kind: 'task-reopened', bounce: true, sig, reopenKey, goal: '', message: reopenedMessage(ro) };
    }
    if (s.plainAnswer) return null;   // this turn answered a question: the stored goal belongs to an earlier turn (plainAnswerTurnOf)
    let goal = ''; try { goal = String(await goalFor(s.name) || ''); } catch { goal = ''; }
    let parts = []; try { parts = doneWhenParts(((await partsOf(s.name)) || []).map(String).slice(0, 8)); } catch { parts = []; }
    // an accepted done closes the goal for good: a later done of the same task (a rewritten line, a leftover fixed) is not questioned again
    if (!s.verified && e.accepted && e.acceptedGoal === goal) return null;
    // answer, not a change: no goal question, no reply to judge (answerOnlyGoal). Judged again on every new
    // done turn: the same session may be given work later, and then it has parts or changed files.
    if (!parts.length && s.cwd && !s.remote && answerOnlyGoal(goal)) {
      let touched = null; try { touched = await touchedOf(s); } catch { touched = null; }
      // a merged branch also shows no changed file: a reply that cites a commit or an integration id reports work, and is judged as work
      if (touched && !touched.length && !evidenceOf(s.text).some((k) => k === 'commit' || k === 'run id')) {
        const txt = textSigOf(s.text);
        if (e.answerOnly !== txt) { e.answerOnly = txt; await note({ session: s.name, kind: 'answer-only', goal: goal.slice(0, 160) }); await save(); }
        return null;
      }
    }
    // a new done turn: a different line, or the same line written after we asked (doneAt later than the ask)
    const fresh = (at) => sig !== e.sig || (s.doneAt && at && s.doneAt > at);
    // the same closing text as the accepted reply is the same turn, whatever its doneAt says: the server re-stamps doneAt of a
    // finished turn (a mid-turn done guess, then a later flip), which re-asked an accepted reply every ~10 min (bug-724947cb)
    const txt = textSigOf(s.text);
    // every Done-when row passes with its evidence: the goal is met and the done is accepted. No reflection question follows
    // (approved suggestion 3, 2026-12-06): suggestions are optional, and a finished session is not woken to say "none".
    if (s.verified) {
      if (!(e.accepted === sig && (e.acceptedText === txt || !(s.doneAt && e.acceptedAt && s.doneAt > e.acceptedAt + 1000)))) {
        Object.assign(e, { sig, at: now(), accepted: sig, acceptedAt: s.doneAt || now(), acceptedText: txt, acceptedGoal: goal, asked: false });
        await note({ session: s.name, accepted: true, evidence: 'verification rows pass', goal: goal.slice(0, 160) });
        await save();
      }
      ledger.proved(s.name, s.text, { parts, doneAt: s.doneAt });   // the approved items this done proves (not tied to a question)
      return null;
    }
    if (e.accepted === sig && (e.acceptedText === txt || !(s.doneAt && e.acceptedAt && s.doneAt > e.acceptedAt + 1000))) return null;
    if (e.sig === sig && !fresh(e.at)) return null;   // already answered this done turn (asked, bounced or accepted)
    const b = e.bounces?.day === day() ? e.bounces : (e.bounces = { day: day(), n: 0, reported: false });
    // 1. fix-first
    const ids = leftoverIdsOf(s.text);
    let left = [];
    if (ids.length >= 2 && !String(s.name).startsWith(TESTER_PREFIX)) {   // a tester is never told to fix what it filed
      let bugs = [], touched = [];
      try { bugs = (await bugsOf()) || []; } catch {}
      try { touched = (await touchedOf(s)) || []; } catch {}
      left = touchedLeftovers(ids, { bugs, touched, name: s.name, elsewhere: elsewhereOf(s.name) });
    }
    let d = null;
    if (left.length >= 2) d = { kind: 'fix-first', bounce: true, message: fixFirstMessage(left), leftovers: left.map((x) => x.id) };
    else if (e.asked && !e.accepted) {
      // 2b. the reply to our question. The turn on screen may not be it (2026-12-06, session goalenclosure): a Stop hook resend replaced
      // an answer with evidence, and a newer request of the owner was graded against the old question. So any reply since the question
      // counts, and a message a person sent since then ends the question.
      let ex = null; try { ex = await exchangeOf(s.name); } catch { ex = null; }
      const replies = [...(ex?.replies || []), ...(ex?.newAsk ? [] : [s.text])];
      const good = replies.map((t) => goalReplyOf(t, goal, parts)).find((r) => r.ok);
      if (good) d = { kind: 'accepted', evidence: good.evidence };
      else if (ex?.newAsk) {
        Object.assign(e, { sig, at: now(), accepted: sig, acceptedAt: s.doneAt || now(), acceptedText: txt, acceptedGoal: goal, asked: false });
        await note({ session: s.name, kind: 'superseded', goal: goal.slice(0, 160) });
        await save();
        return null;
      } else {
        const r = goalReplyOf(s.text, goal, parts);
        d = { kind: 'reply-rejected', bounce: true, message: replyBounceMessage(goal, r), missing: r.missing };
      }
    } else {
      // a first done that already answers the question is accepted without asking it (owner 2026-12-14, session task327-offline-map: a
      // docs-only done paid a second full turn to restate what it had said). Stricter than a reply: the goal must be stated in words
      // (`Goal: ...`) or every recorded part must carry its own evidence; a done line with a bare id is still asked.
      const r = goal ? goalReplyOf(s.text, goal, parts) : null;
      const stated = parts.length > 0 || /\bgoal(?: as given)?\s*[:=]\s*(?!achieved\b)\S+(?:\s+\S+){1,}/i.test(unmark(String(s.text || '')));
      d = r?.ok && stated ? { kind: 'accepted', evidence: r.evidence, unasked: true } : { kind: 'ask', message: goalQuestion(goal, parts) };
    }
    d.goal = goal; d.sig = sig;
    if (d.kind === 'accepted') {
      Object.assign(e, { sig, at: now(), accepted: sig, acceptedAt: s.doneAt || now(), acceptedText: txt, acceptedGoal: goal, asked: false });
      await note({ session: s.name, accepted: true, evidence: d.evidence, ...(d.unasked ? { unasked: true } : {}), goal: goal.slice(0, 160) });
      ledger.proved(s.name, s.text, { parts, doneAt: s.doneAt });
      await save();
      return d;
    }
    if (d.bounce && b.n >= BOUNCES_PER_DAY) {
      Object.assign(e, { sig, at: now() });
      if (!b.reported) {
        b.reported = true;
        await record({ key: `goal-check-cap:${s.name}`, title: `${s.name}: done bounced ${b.n} times today by the goal check`, body: `${d.kind}: ${(d.missing || d.leftovers || []).join(' | ').slice(0, 260)}${goal ? ` · goal: ${goal.slice(0, 160)}` : ''}`, url: '/', priority: 'default' }).catch(() => {});
        await note({ session: s.name, capped: true, kind: d.kind });
      }
      await save();
      return { kind: 'capped', goal, sig, was: d.kind };
    }
    if (s.canAnswer === false) {   // a Mac stop under the loop guard: ghosty cannot type back (tmux route), the manager can SendMessage; a bounce goes to the manager
      Object.assign(e, { sig, at: now() });
      if (d.bounce) await record({ key: `goal-check:${s.name}`, title: `${s.name}: done not accepted by the goal check (Mac: reply with SendMessage to the session name)`, body: (d.missing || d.leftovers || []).join(' | ').slice(0, 300), url: '/', priority: 'default' }).catch(() => {});
      await note({ session: s.name, kind: d.kind, unanswerable: true }); await save();
      return { ...d, message: null, unanswerable: true };
    }
    if (mode() === 'dry') { Object.assign(e, { sig, at: now() }); await note({ dry: true, session: s.name, kind: d.kind }); await save(); return { ...d, dry: true }; }
    return d;
  }
  // is a goal question still waiting for its reply? (the done check then grades at once)
  const waiting = (name) => !!st?.s?.[name]?.asked && !st.s[name].accepted;
  // nothing is claimed before a send any more (approved suggestion 3, 2026-12-06): kept for the done-check's call shape
  const unsent = async () => {};
  // the caller delivered d.message to the session
  async function sent(name, d) {
    await load();
    const e = (st.s[name] ||= {});
    if (d.kind === 'accepted') return;   // already recorded by evaluate(); nothing is sent with it, and `accepted` must stay set
    if (d.kind === 'task-reopened') { e.reopenTold = d.reopenKey; await note({ session: name, kind: d.kind }); await save(); return; }
    Object.assign(e, { sig: d.sig, at: now(), asked: d.kind !== 'fix-first', accepted: null });   // fix-first: the next done is asked the question afresh
    if (d.bounce) { const b = e.bounces?.day === day() ? e.bounces : (e.bounces = { day: day(), n: 0, reported: false }); b.n += 1; e.total = (e.total || 0) + 1; }
    await note({ session: name, kind: d.kind, goal: (d.goal || '').slice(0, 160), ...(d.missing ? { missing: d.missing } : {}), ...(d.leftovers ? { leftovers: d.leftovers } : {}) });
    await save();
  }
  // counts for the manager's status scan: bounced dones per session today
  async function snapshot() {
    await load();
    const today = day(), sessions = {};
    for (const [n, e] of Object.entries(st.s)) {
      const nb = e.bounces?.day === today ? e.bounces.n : 0;
      if (nb || e.asked) sessions[n] = { bouncedToday: nb, capped: nb >= BOUNCES_PER_DAY, waitingForReply: !!e.asked && !e.accepted };
    }
    return { at: new Date(now()).toISOString(), day: today, bouncesPerDay: BOUNCES_PER_DAY, bouncedToday: Object.values(sessions).reduce((a, x) => a + x.bouncedToday, 0), sessions };
  }
  // drop gone tmux sessions; Mac rows (mac:...) are not tmux panes and stay
  async function forget(live) { await load(); let ch = false; for (const n of Object.keys(st.s)) if (!live.has(n) && !n.startsWith('mac:')) { delete st.s[n]; ch = true; } if (ch) await save(); }
  // When the round with this goal was closed: the time of the done turn it was accepted on (ISO), or null while it is open
  async function closedAt(name, goal) {
    await load();
    const e = st.s[name];
    if (!e) return null;
    if (goal && e.acceptedGoal && e.acceptedGoal !== goal) return null;   // another goal under the same name: this round was never closed
    const times = [e.accepted ? e.acceptedAt : null].filter((t) => Number.isFinite(t) && t > 0);
    return times.length ? new Date(Math.min(...times)).toISOString() : null;
  }
  // was a done of this session accepted that was given after `since` (ms)?
  async function acceptedAfter(name, since = 0) {
    await load();
    const e = st.s[name];
    return !!e?.accepted && e.acceptedAt > since;
  }
  // is the turn on screen a done line the checks refuse (leftovers, a failing Verification)? A later done is judged on its own line.
  async function refused(name, text) {
    await load();
    if (!DONE_KINDS.has(lastStatus(text)?.kind) || st.s[name]?.acceptedText === textSigOf(text)) return false;   // the very turn it accepted passes
    let goal = '', parts = [];
    try { goal = String(await goalFor(name) || ''); parts = doneWhenParts(((await partsOf(name)) || []).map(String).slice(0, 8)); } catch { /* judged on the line alone */ }
    return !reflectionEligible(text, { goal, parts, elsewhere: elsewhereOf(name) });
  }
  // a new session took the name: nothing of the old one's counts
  async function drop(name) { await load(); if (st.s[name]) { delete st.s[name]; await save(); } }
  return { evaluate, waiting, unsent, sent, snapshot, forget, drop, closedAt, acceptedAfter, refused };
}
