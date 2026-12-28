// Done check (owner/manager, 2026-10-15): a session's "STATUS: done" is checked against git, not trusted. TASK59 said
// "shipped, nothing pending" with 7 commits that were never on main. Every 5 min, for each idle session whose last STATUS
// is done: commits on its checkout (and on the branches / worktrees its closing text names) that are not on origin/main (equivalent patches count as merged; VERSION.txt-only
// stamps ignored) and uncommitted tracked files. A mismatch gets one feed line and one message to the session (while it
// is idle and the host is not busy), once per finding. Switch: manager.json `doneCheck` "live" (default) | "dry" | "off".
// Journal: done-check.jsonl.
import { heldByDraft } from './check-guard.js';
import { claimsLive, claimMessage } from './deploy-live.js';
import { proofGapOf, ofThisRound, proofGapMessage } from './proof-risk.js';
import { isRuntimeDoc } from './merge-policy.js';
import { pushableItems } from './done-leftovers.js';
import { cosmeticOf } from './auto-ship.js';
import { computeStopState, doneWhileMessage } from './stop-state.js';
import { doneButFailedOf, doneButFailedMessage, proofWithoutEvidenceOf, proofWithoutEvidenceMessage, blockedHonestyOf, blockedHonestyMessage, failedHonestyOf, failedHonestyMessage, fixableNeedsManagerOf, fixableNeedsManagerMessage, doneWithOpenOf, doneWithOpenMessage, DECIDED_RULE, verificationOf, verificationMessage, timeBoxWakeMessage, laneWaitOf, unknownStatusWordOf, unknownStatusWordMessage, lastStatus as lastStatusOf } from './status-honesty.js';
import { testerDoneMessage, TESTER_PREFIX } from './tester-worker.js';
import { bareTurnOf, answersOnlyOf, plainAnswerTurnOf } from './goal-check.js';
import { summaryOf } from './public/reader-summary.js';
import { isBareStatus } from './public/status-line.js';
import { withChecklist } from './closing-checklist.js';
import { openChildrenOf, openChildrenMessage } from './open-children.js';
import { openListOf, sessionPagesOpen, openListFinding, openListMessage } from './open-list.js';
import { readFile, writeFile, appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

// Long-lived branches (owner, 2026-10-28): a session that merely sat in a checkout of one (the manager's task44-ai-manager, 13 commits
// ahead of main by design) is not judged on it: 3 false wakes in a day. manager.json `doneCheckIgnoreBranches`, default below.
export const DEFAULT_IGNORE_BRANCHES = ['task44-ai-manager'];
export const POLL_MS = 5 * 60 * 1000;
// Test only (scripts/test-dashboard.js --done-check): GHOSTY_TEST_DONE_CHECK_SEC runs the first check and every next one that many
// seconds apart, so an end-to-end test does not wait minutes. Unset (the live service): null, the usual times. Every hold and rule is unchanged.
export function testPaceMs(env = process.env) {
  const s = Number(env.GHOSTY_TEST_DONE_CHECK_SEC);
  return s >= 1 ? s * 1000 : null;
}
const FETCH_EVERY_MS = 30 * 60 * 1000;
const REFETCH_MS = 60 * 1000;   // the re-read before a message: at most one fetch a minute per repo
const MAX_NUDGES_PER_TICK = 2;
const MAX_LOAD_PER_CORE = 1.5, MIN_RAM_AVAIL_PCT = 20;
// The goal / reflection questions go to sessions that have finished, and a done is not final until they are answered (owner 2026-11-26: "ask the question
// sooner"): their own cap, a looser load line, and an early check when a session has just finished (soon()). Bounces keep the limits above.
export const MAX_ASKS_PER_TICK = 4, ASK_MAX_LOAD_PER_CORE = 3, SOON_MS = 30 * 1000, SOON_GAP_MS = 60 * 1000;
const LOAD_HELD_KEEP_MS = 24 * 3600e3, LOAD_HELD_MAX = 500;

// The manager event for a builder held without an accepted done. held: loadHeldOf's answer, so that a done the busy host kept the
// check from reaching is not read as a refused one. The event keeps 300 characters of a body: both wordings fit.
export function unacceptedBody({ task, tester, since }, held = null) {
  const hm = (ms) => new Date(ms).toISOString().slice(11, 16);
  if (!held) return `Task ${task}: ${tester} builds approved suggestions and no done of this round is accepted since ${since} (see goal-check.jsonl). Have it finish and end done, or record its result as final (accept_final); the harness then closes it.`;
  return `Task ${task}: ${tester} has no accepted done. The busy host delayed the done check: held ${held.n} time(s), ${hm(held.first)}-${hm(held.last)} UTC (done-check.jsonl), so it may be unchecked, not refused (goal-check.jsonl). Else have it end done, or accept_final.`;
}
const IGNORED = ['VERSION.txt'];   // build stamps a hook rewrites on every commit

// Pure. facts: one checkout's { branch, notOnMain: [{sha, subject}], uncommitted: [path], where? }, or a list of them
// (the session's folder plus the branches / worktrees it names) -> a finding, or null when git agrees with "done".
// ruleOn(id): the owner's per-line switches (public/rule-switches.js RULE_LINES): donecheck.notOnMain / donecheck.uncommitted off = not judged.
export function finding(facts, ruleOn = () => true) {
  const list = (Array.isArray(facts) ? facts : [facts]).filter(Boolean)
    .map((f) => ({ ...f, notOnMain: ruleOn('donecheck.notOnMain') ? f.notOnMain || [] : [], uncommitted: ruleOn('donecheck.uncommitted') ? f.uncommitted || [] : [] }));
  const parts = [];
  for (const f of list) {
    const at = f.where ? ` in ${f.where}` : '';
    if (f.notOnMain.length) parts.push(`${f.notOnMain.length} commit(s) on ${f.branch || 'HEAD'}${at} not on main (${f.notOnMain.slice(0, 3).map((c) => c.sha).join(', ')})`);
    if (f.uncommitted?.length) parts.push(`${f.uncommitted.length} uncommitted file(s)${at} (${f.uncommitted.slice(0, 3).join(', ')})`);
  }
  return parts.length ? { text: parts.join('; '), sig: createHash('sha1').update(JSON.stringify(list.map((f) => [f.branch, f.where, f.notOnMain.map((c) => c.sha), f.uncommitted]))).digest('hex').slice(0, 12) } : null;
}

// Pure. The lane's requests -> the branches only other sessions have sent: one this session sent too, or asked for, stays its own.
export function othersBranches(requests = [], name) {
  const mine = new Set(), theirs = new Set();
  for (const r of requests) if (r.branch) (r.session === name || r.forSession === name ? mine : theirs).add(r.branch);
  return [...theirs].filter((b) => !mine.has(b));
}

// Pure. Branch names and absolute / ~ paths a closing text names (candidates only; git decides which exist).
export function namedRefs(text, home = '') {
  const t = String(text || '');
  const paths = [...new Set((t.match(/(?:~|\/home\/[\w.-]+)\/[\w.\/-]+/g) || []).map((x) => x.replace(/^~/, home).replace(/[.,;:)]+$/, '')))].slice(0, 5);
  const words = [...new Set((t.match(/\b[a-z][\w.-]*[\/-][\w.\/-]*[\w]\b/gi) || []).filter((w) => !w.includes('//') && !/^(?:origin\/)?(?:main|master|HEAD)$/.test(w) && w.length <= 80))].slice(0, 12);
  return { paths, branches: words.map((w) => w.replace(/^origin\//, '')) };
}

// (A) Found-bugs enforcement (owner, 2026-10-28): a `STATUS: done` line carries `bugs: none | fixed <what> | reported <id>`.
// The text the checks read: the long closing text (90 lines) when the stop has one, else the 16-line excerpt. A `Verification:` block of six
// wrapped rows is longer than the excerpt: harness-pass2-opus was told "no Verification: block" on 2026-11-12 with the block on screen.
export const closingTextOf = (stall) => String(stall?.closing || stall?.excerpt || '').slice(-6000);

// (2) The bugs field is optional on a done line (approved suggestion 5, 2026-12-06): it is read when a fix is shipped, and
// evidenceGapOf asks for it then. Parsed here for that read and for tests; no check wakes a done line for its absence.
export function bugsFieldOf(text) {
  const lines = String(text || '').split('\n');
  let at = -1;
  lines.forEach((l, i) => { if (/^\W*STATUS:/i.test(l.trim())) at = i; });
  if (at < 0) return null;
  let line = lines[at].trim();
  for (let j = at + 1; j < lines.length && /^\s{2,}\S/.test(lines[j]) && !/^\W*STATUS:/i.test(lines[j].trim()); j++) line += ' ' + lines[j].trim();
  if (!/^\W*STATUS:[*_`]*\s*done\b/i.test(line)) return null;
  const m = /\bbugs\s*[:=]\s*[*_`]*(none|fixed|reported)\b/i.exec(line);
  return m ? { value: m[1].toLowerCase() } : { missing: true };
}

// (C) Closing review (owner, 2026-11-10; narrowed 2026-12-06, approved suggestion 5): agents wrote a clean `STATUS: done` and only the
// owner's "any leftover before we close?" showed it was not done (3 sessions on 2026-11-09). A done line carries
// `closing review: leftovers none · unverified none` (anything else holds the done line: status-honesty.js doneWithOpenOf). The docs
// segment is gone: a doc nobody asked to update is not an open item, and the closing review is checked for work, not paperwork.
// Pure. -> null when the last STATUS is not a literal done; { missing: true } without the segment (or with a part absent:
// `parts` lists the missing ones); else { leftovers, unverified, openLeftovers } where openLeftovers is the leftovers text
// when it is neither none nor filed ids (bug-/idea-/int- ids), i.e. work named but neither fixed nor filed.
const REVIEW_PARTS = ['leftovers', 'unverified'];
export function closingReviewOf(text) {
  const lines = String(text || '').split('\n');
  let at = -1;
  lines.forEach((l, i) => { if (/^\W*STATUS:/i.test(l.trim())) at = i; });
  if (at < 0) return null;
  let line = lines[at].trim();
  for (let j = at + 1; j < lines.length && /^\s{2,}\S/.test(lines[j]) && !/^\W*STATUS:/i.test(lines[j].trim()); j++) line += ' ' + lines[j].trim();
  if (!/^\W*STATUS:[*_`]*\s*done\b/i.test(line)) return null;
  const REVIEW = /\bclosing[ -]review\s*[:=]\s*(.*)$/i;
  // A review on its own row above the STATUS line counts too (owner 2026-12-07: no resend for layout).
  const own = lines.slice(0, at).map((l) => l.replace(/[*_`]+/g, '').trim()).filter((l) => /^\W*closing[ -]review\s*[:=]/i.test(l)).pop();
  const seg = REVIEW.exec(line.replace(/[*_`]+/g, '')) || (own ? REVIEW.exec(own) : null);
  if (!seg) return { missing: true, parts: REVIEW_PARTS };
  const body = seg[1].replace(/[;|]\s*bugs\s*[:=].*$/i, '');
  const out = {};
  for (const k of REVIEW_PARTS) {
    const m = new RegExp(`\\b${k}\\s*:?\\s+(.+?)(?=\\s*[·;|]\\s*(?:${REVIEW_PARTS.join('|')}|bugs)\\b|\\s+(?:${REVIEW_PARTS.filter((x) => x !== k).join('|')})\\s*:|$)`, 'i').exec(body);
    if (m) out[k] = m[1].trim().replace(/[.,;·\s]+$/, '');
  }
  const absent = REVIEW_PARTS.filter((k) => !out[k]);
  if (absent.length) return { missing: true, parts: absent };
  const l = out.leftovers;
  // a filed id may carry a note: `bug-298c8750 (host-or-device: the owner's Mac)` is filed, not open work (3 false pushes on 2026-11-11)
  const ids = l.replace(/\s*\([^()]*\)/g, '').replace(/\s*[;,]?\s*$/, '');
  out.openLeftovers = /^(?:none|nothing|n\/a|-)\b/i.test(l) || /^(?:(?:filed|reported)\s*:?\s*)?(?:[\w]+-[0-9a-f]{6,}[\s,;]*(?:and\s+)?)+$/i.test(ids) ? null : l;
  return out;
}
export function closingReviewMessage() {
  return withChecklist('Done check: your STATUS: done line has no closing review. Before we close this session: any leftover, or anything you did not verify? Do it now, then rewrite the done line. '
    + '(1) Leftovers: finish each one now; a filed bug of your task is still a leftover until fixed. One that another live session has claimed is theirs: name it in `bugs: reported <id>`. A bug unrelated to your task is filed with `found-bug --title ... --blocking no`. ' + DECIDED_RULE + ' '
    + '(2) Suggestions for improvement (beyond the goal) are not leftovers: they are optional, and building one unasked is still forbidden. '
    + '(3) List what you did NOT verify. '
    + '(4) One rewrite answers every later check (owner 2026-12-04: one combined checklist, not five round trips): the same reply also carries the `Summary:` block and, above the STATUS line, a `Verification:` block with one `pass | fail | not checked` row per `Done when` line, same numbers, each with its evidence (a cosmetic change needs one row only, approved suggestion 7); with all rows `pass` the goal question is not asked again. '
    + 'With anything still open or unverified the status is not done. Else end with `STATUS: done — <what> · closing review: leftovers none · unverified none` (no bugs field unless you fixed or filed one).', { skip: ['bugs'] });
}

// (O) Release note and bug record after a code fix (owner, 2026-11-13): a session shipped token-cap / cache / device-name fixes through 3 integrations and
// ended `closing review: docs updated (...) · bugs: none` with no release-note entry and no bug record; the owner had to ask. `integrations` are the session's
// merged lane requests ({ id, repo, branch, files, subjects }, from integration-lane.js `mergedFor`). Pure.
// Owner 2026-12-03 ("i dont want no release note at all on mycodebox this is only for virtualpytest"): the note is asked for VirtualPyTest merges only;
// the bug record stays for both repositories. docs/RELEASE-NOTES.md was removed on 2026-12-05 (owner: mycodebox needs no release note).
export const RELEASE_NOTE_FILES = { virtualpytest: /(^|\/)docs\/release_note\/README\.md$/ };
const NOT_CODE = /(^|\/)docs\/|\.md$|^VERSION\.txt$|(^|\/)package-lock\.json$/;
const isCode = (f) => isRuntimeDoc(f) || !NOT_CODE.test(f);   // a runtime skill .md is shipped behaviour: it owes a release note
const FIX_RE = /\b(?:fix(?:e[sd])?|bug(?:fix)?|hotfix|regression)\b/i;
const BUG_ID = /\bbug-[0-9a-f]{6,}\b/i;
const doneLineOf = (text) => {
  const lines = String(text || '').split('\n');
  let at = -1;
  lines.forEach((l, i) => { if (/^\W*STATUS:/i.test(l.trim())) at = i; });
  if (at < 0) return '';
  let line = lines[at].trim();
  for (let j = at + 1; j < lines.length && /^\s{2,}\S/.test(lines[j]) && !/^\W*STATUS:/i.test(lines[j].trim()); j++) line += ' ' + lines[j].trim();
  return /^\W*STATUS:[*_`]*\s*done\b/i.test(line) ? line.replace(/[*_`]+/g, '') : '';
};
// -> { releaseNote: [repo...], bug: { fixIds, why } | null } (both empty = nothing to ask)
// since: the stored goal's round start (proof-risk.js ofThisRound). It limits the bug record only: a fix merged in an earlier round was recorded there.
// recorded: integration ids an earlier done line of this session already covered with a bug record (or owed none); never asked
// again (owner 2026-12-14: a handover turn was bounced for fixes the previous done line had already named).
export function evidenceGapOf(text, integrations, goal = '', { since = null, recorded = [] } = {}) {
  const line = doneLineOf(text);
  const ints = (integrations || []).filter((i) => i && Array.isArray(i.files));
  if (!line || !ints.length) return null;
  const docs = closingReviewOf(text)?.docs || '';   // older done lines still carry a docs segment: it can hold the release-note reason
  const reasoned = /\brelease[ -_]?notes?\s+(?:none needed|not needed|n\/a)\s*[:(\-—]\s*\S.{5,}/i.test(`${text}\n${docs}`);
  const releaseNote = [];
  for (const repo of Object.keys(RELEASE_NOTE_FILES)) {
    const mine = ints.filter((i) => i.repo === repo);
    if (!mine.some((i) => i.files.some((f) => isCode(f)))) continue;   // docs-only or no integration of this repo: no note owed
    if (reasoned || mine.some((i) => i.files.some((f) => RELEASE_NOTE_FILES[repo].test(f)))) continue;   // the merged diff carries an entry, or a stated reason
    releaseNote.push(repo);
  }
  // a cosmetic change (auto-ship.js: public/, docs, tests only) owes no bug record (owner 2026-12-05: a CSS nudge was woken for one)
  const seen = new Set(recorded || []);
  const round = ofThisRound(ints, since).filter((i) => !cosmeticOf(i.files) && !seen.has(i.id));
  const fixes = round.filter((i) => i.files.some((f) => isCode(f)) && FIX_RE.test([i.branch, ...(i.subjects || [])].join(' ')));
  let bug = null;
  if (fixes.length || (round.some((i) => i.files.some((f) => isCode(f))) && (BUG_ID.test(goal) || /\bfix\b/i.test(goal)))) {
    const seg = /\bbugs\s*[:=]\s*(.*)$/i.exec(line)?.[1] || '';
    const named = BUG_ID.test(seg);
    const none = /^none\b[\s:;,(—-]*(.{8,})/i.exec(seg);   // `bugs: none` needs a reason after a fix
    // a bug inside the session's own task is never filed (found-bug, owner 2026-11-25): `bugs: fixed — <what>` in words is the record (manager 2026-11-26)
    const said = /^fixed\b[\s:;,(—-]*(.{8,})/i.exec(seg);
    if (!named && !none && !said) bug = { ids: (fixes.length ? fixes : round).map((i) => i.id).slice(0, 3) };
  }
  return releaseNote.length || bug ? { releaseNote, bug } : null;
}
export function evidenceGapMessage(g) {
  const parts = [];
  if (g.releaseNote.length) parts.push(`(1) Release note: you merged code (${g.releaseNote.join(', ')}) and no integration of yours touches the release note (docs/release_note/README.md), and your closing review names none. Add the entry now on your branch and \`integrate request\` it, or write \`docs ... release note none needed: <reason>\`.`);
  if (g.bug) parts.push(`(2) Bug record: your work fixed something (integration ${g.bug.ids.join(', ')}) but the bugs field does not say what. A bug inside your own task is never filed: write \`bugs: fixed — <what was broken>\`. A filed bug you fixed: resolve it with \`found-bug --resolve <id> --commit <integration id>\` and write \`bugs: fixed <id>\`. \`bugs: none\` is only accepted with a reason after it (for example \`bugs: none — a feature, nothing was broken\`).`);
  return (`Done check: your STATUS: done line is missing evidence for a change you shipped. ${parts.join(' ')} Then rewrite the done line (keep the closing review and bugs fields) and end with a STATUS line. One rewrite answers every later check: put the \`Summary:\` block and, for a goal with a pass condition, the \`Verification:\` block (one row per \`Done when\` point: \`pass\` / \`fail\` / \`not run\` and its evidence) in the same reply, so no other check sends you back.`);
}

// Owner rule 2026-11-03: a session ends only when everything is finished. `STATUS: done` with leftovers, `STATUS: not fully confirmed`
// and `STATUS: partial` are not end states: the session is sent back to finish. Real stops are waiting: / blocked: / needs-owner: / needs-manager:.
export const LEFT_PUSHES_PER_DAY = 3;
export const REVIEW_PUSHES_PER_DAY = 3;
export const REVIEW_MAX_AGE_MS = 6 * 3600 * 1000;   // only recent done turns: old idle sessions are not woken by the rollout
const lastStatusLine = (text) => { const l = String(text || '').split('\n').filter((x) => /^\W*STATUS:/i.test(x.trim())); return l[l.length - 1] || ''; };
export function leftoversMessage(items) {
  return withChecklist(`Done check: your STATUS is not an end state, work is still left: ${items.slice(0, 3).join(' | ').slice(0, 280)}. Finish it now. ${DECIDED_RULE} Otherwise the only acceptable stops are \`STATUS: waiting: <system wait id>\`, \`STATUS: blocked: <hard-floor/physical/lease reason + what you tried>\` or \`STATUS: needs-owner:\` for a hard-floor item. Never ask the owner for anything you can do yourself. "Not fully confirmed" is not an end state.`);
}
// Pure. The last STATUS line of the text, if it is a literal not-fully-confirmed / partial -> the remaining list ('' when none named), else null.
export function unconfirmedStatusOf(text) {
  const lines = String(text || '').split('\n');
  let at = -1;
  lines.forEach((l, i) => { if (/^\W*STATUS:/i.test(l.trim())) at = i; });
  if (at < 0) return null;
  let line = lines[at].trim();
  for (let j = at + 1; j < lines.length && /^\s{2,}\S/.test(lines[j]) && !/^\W*STATUS:/i.test(lines[j].trim()); j++) line += ' ' + lines[j].trim();
  const m = /^\W*STATUS:[*_`]*\s*(?:not fully confirmed|partial)\b[*_`]*[\s:—–-]*(.*)$/i.exec(line);
  return m ? m[1].trim() : null;
}
// (D) Wait while an equivalent is free (owner 2026-11-10): a final `STATUS: waiting: lease ...` / `ticket ...` is not accepted while the
// session's own ticket has a healthy free equivalent (lease service `equivalents_free`). One push with the exact command; the manager is
// told when a later stop (a different STATUS line) still waits on that ticket. Pure. -> true when the last STATUS is a lease/ticket wait.
export function waitingOnLeaseStatus(text) {
  const line = lastStatusLine(text);
  return /^\W*STATUS:[*_`]*\s*waiting\b/i.test(line) && /\b(?:lease|ticket|t-[0-9a-f]{6,}|vpt-lease|device\d*|host)\b/i.test(line);
}
// A waiting line that states why exactly this resource is needed and names an actual difference is accepted (owner 2026-11-10):
// `STATUS: waiting: lease ... needs exactly <host>/<device>: other box is another firmware variant`. "Needs exactly X" alone, with no difference, is not.
const DIFFERENCE_RE = /\b(?:model|variant|firmware|version|server|registered|registration|known[- ]broken|account|login|profile|keymap|dongle|lirc|hardware|only (?:one|box|device) (?:with|that)|not (?:present|working|reachable)|unreachable|off the network|q\d{2,4})\b/i;
export function acceptedWaitReason(text) {
  const line = lastStatusLine(text);
  return /\b(?:needs? (?:exactly|only)|because|reason[: ]|must (?:be|run on))\b/i.test(line) && DIFFERENCE_RE.test(line);
}
export function equivalentWaitMessage(eq) {
  const notOffered = (eq.refused || []).slice(0, 4).map((x) => `${x.resource} (${x.reason})`);
  const r = (eq.resources || []).join(',') || '?';
  const cmd = `vpt-lease ticket ${eq.ticketId} --cancel && vpt-lease claim ${eq.env} ${eq.equivalents[0]} --agent ${eq.agent || '<your agent>'} --kind host --wait`;
  return `Done check: your STATUS: waiting line is not accepted: your ticket ${eq.ticketId} on ${eq.env}/${r} waits while a healthy equivalent is free now (${eq.equivalents.slice(0, 4).join(', ')}). Never wait on a named device while an equivalent is free. Run: ${cmd}  (next time claim ${eq.env} --any ${eq.group || '<group>'} --wait, see vpt-lease inventory ${eq.env}). Then continue with your work. If your work needs exactly ${r}, say in the STATUS line which difference makes the others unusable (model, firmware, backend server registration, known broken, account): a line that names one is accepted, then use --no-auto-equivalent.${notOffered.length ? ` Not offered, and why: ${notOffered.join('; ')}.` : ''}`;
}
export function leftoverItemsOf(text) {
  const items = pushableItems(text) || [];
  const m = /^\W*STATUS:\s*(?:done|ok|complete|completed|finished)\b.*?\bnot fully confirmed\b[:\s-]*(.*)$/im.exec(String(text || ''));
  if (m) items.push(`not fully confirmed${m[1] ? ': ' + m[1].trim() : ''}`);
  const cr = closingReviewOf(text);
  if (cr?.openLeftovers) items.push(`closing review leftovers: ${cr.openLeftovers}`);
  const u = unconfirmedStatusOf(text);
  if (u !== null) items.push(`not fully confirmed${u ? ': ' + u : ''}`);
  return items;
}

// (E) Ship without asking (owner, 2026-11-11): a Haiku session on the Mac ended "Nothing is committed. If you want, I can open the dialog ...
// then commit" with no STATUS line, no typecheck and no `integrate request`; AGENTS.md already authorises all of it. A closing text
// with no STATUS line that offers / asks permission for an authorised step (commit, push, merge, deploy, check, typecheck, open the
// browser) while git shows unpushed work gets ONE push (cap per day). Hard-floor topics are never nudged. Pure.
export const SHIP_PUSHES_PER_DAY = 2;
const OFFER_RES = [
  /\b(?:nothing|none of (?:it|this|that)) (?:is|has been|was|got) (?:yet )?(?:committed|pushed)\b/i,
  /\bnot (?:yet )?(?:committed|pushed|merged|deployed|visually checked|type-?checked)\b/i,
  /\b(?:haven'?t|have not|did not|didn'?t) (?:yet )?(?:run|ran|checked|committed|pushed|verified|type-?checked)\b/i,
  /\b(?:should|shall|can|could|may) I (?:go ahead and |now |also )?(?:commit|push|merge|deploy|open|run|check|verify|type-?check|integrate|proceed|go ahead)\b/i,
  /\b(?:do you )?want me to\b/i, /\bwould you like me to\b/i,
  /\bif you(?:'d)? (?:want|like|prefer|wish)\b[^.?!\n]{0,80}\bI (?:can|could|'ll|will)\b/i,
  /\bI (?:can|could) (?:also )?(?:open|commit|push|run|check|verify|merge|deploy)\b[^.?!\n]{0,80}\bif you\b/i,
];
const HARD_FLOOR = /\b(?:delet\w+|credentials?|secrets?|passwords?|tokens?|payments?|money|invoice|sudoers|force[- ]push|history rewrite|publish(?:ing)? (?:a |the )?package|push(?:ing)? tags?|production (?:database|db)|drop table|destructive migration)\b/i;
export function shipOfferOf(text) {
  const t = String(text || '');
  if (lastStatusLine(t)) return null;   // sessions that end with a STATUS line have their own paths
  const tail = t.slice(-900);
  if (HARD_FLOOR.test(tail)) return null;
  for (const re of OFFER_RES) { const m = re.exec(tail); if (m) return m[0].trim().slice(0, 80); }
  return null;
}
export function shipOfferMessage(f) {
  return `Done check: you ended on an offer or a permission question, and git shows unfinished work (${f.text}). You are authorised (AGENTS.md, autonomy by default): do not ask. Now: run the touched tests / typecheck yourself, verify yourself if you judge it useful (headless Playwright, skill vpt-headless-verify, is optional) instead of asking the owner, commit by explicit path, \`git push -u origin <branch>\`, then \`integrate request <branch> [--deploy frontend|server|host]\`. Never end a turn with "I can ...", "if you want" or "should I" for a step the rules already allow. End with a STATUS line (waiting: integration <id> or done with the closing review). Hard-floor items (data deletion, credentials, money, sudoers, force-push) are the only questions.`;
}

export function message(f) {
  return `Done check: your STATUS says done, but git disagrees: ${f.text}. Finish it the normal way (commit, merge to main when the merge evaluation passes, push, deploy if needed), or reply with one line saying why it stays as is. End with a STATUS line.`;
}

// Parse `git status --porcelain --untracked-files=no` lines into paths, minus ignored stamps.
export function uncommittedOf(porcelain) {
  return String(porcelain || '').split('\n').filter(Boolean).map((l) => l.slice(3).split(' -> ').pop().trim()).filter((p) => p && !IGNORED.includes(p));
}

// (R) The owner's summary (owner 2026-11-28, docs/READER-SUMMARY.md): a final closing turn (done / failed / blocked) carries
// `Summary:` and 1 to 10 short lines before `Verification:` and the STATUS. A needs-* turn often only asks or confirms: it is
// not woken for a missing summary (approved suggestion 8, 2026-12-06). The reader shows it and the play button reads it. Pure.
export const SUMMARY_KINDS = new Set(['done', 'failed', 'blocked']);
export const SUMMARY_PUSHES_PER_DAY = 2;
export const MESSAGE_HOLD_MS = 2 * 60000;   // no done-check message right after another message, dashboard or not (job notice, peer): the two compete for the agent (2026-11-29/30)
// -> null (nothing to ask: no closing STATUS of those kinds, or a good summary) | { kind, missing, tooLong, lineCount }
export function summaryGapOf(text) {
  const st = lastStatusOf(text || '');
  if (!st || !SUMMARY_KINDS.has(st.kind) || isBareStatus(text)) return null;   // a bare done line answers a follow-up (short closing, owner 2026-12-05)
  const sm = summaryOf(text);
  if (sm?.lines.length && !sm.tooLong) return null;
  return { kind: st.kind, missing: !sm?.lines.length, tooLong: !!sm?.tooLong, lineCount: sm?.lineCount || 0 };
}
export const summarySig = (text) => createHash('sha1').update(lastStatusOf(text || '')?.line || '').digest('hex').slice(0, 12);
// manager.json summaryCheck -> the server's mode. Live since the owner turned the reminders on (2026-11-29, suggestion 16); 'dry' / 'off' switch back.
export const summaryModeOf = (v) => (v === 'dry' || v === 'off' ? v : 'live');
export function summaryMessage() {
  return withChecklist('Done check: your last message has no `Summary:` block, or it is longer than 10 lines (or a line is over 160 characters). '
    + 'The owner reads only the summary and the STATUS on the phone, and the play button reads only the summary. '
    + 'Add `Summary:` with 1 to 10 short plain-language lines, bullet points are fine (what happened, what it means, what the owner must do; no ids, paths or commands) just before `Verification:`, then repeat the STATUS line unchanged. '
    + 'For an owner decision, the optional labelled lines `What happened:`, `You decide:`, `Choice 1:`, `Choice 2:`, `I recommend:`, `If you do nothing:` give the owner answer buttons.');
}

// Pure. Owner 2026-12-06 (no ping-pong after the lane): a bare done line from a session whose request the lane merged answers that
// lane result. Its closing block (Summary, Verification, reflection) was given and checked in the waiting turn before the lane
// (scripts/closing-guard-hook.js), so the Verification rows, the goal gate and the reflection question do not send it back.
export function laneFollowUp(text, integrations = []) {
  return isBareStatus(text) && Array.isArray(integrations) && integrations.length > 0;
}

export function createDoneCheck({
  stateDir, git, listDone: listDoneAll, send: sendRaw, record = async () => {}, equivalentOf = async () => null, goalOf = async () => '', mode = () => 'live', home = process.env.HOME || '',
  pressure = () => ({ loadPerCore: 0, ramAvailPct: 100 }), now = Date.now, pollMs = POLL_MS, log = console, ignoreBranches = () => DEFAULT_IGNORE_BRANCHES,
  pendingLiveOf = async () => [],   // (P) the session's deployed integrations that are not live yet: [{ id, deployId, truth }] (deploy-live.js)
  integrationsOf = async () => [],   // (O) the session's merged lane requests: [{ id, repo, branch, files, subjects }]
  goalGate = null,   // goal-check.js createGoalGate: (H) below
  testerDoneOf = () => null,   // a tester's done is judged by its recorded verdict, not the tested task's lines (tester-worker.js)
  goalEntryOf = () => null, listSessions: listSessionsAll = async () => [], liveNames = async () => (await listSessionsAll()).map((s) => s.name), timeBoxMode = () => 'dry', laneQueueOf = () => [], draftNow = async () => false,   // (K) Verification block per stored Done-when line; (L) time box wake (dry first)
  skipSession = () => false,   // (check-guard.js) sessions no check reads or types into
  stopFacts = null, stateMode = () => 'dry',   // (J) a done line while the harness sees a running / waiting fact: not accepted as done (stop-state.js); dry until manager.json stopState is live
  finalAccepted = () => false, handedOff = () => new Set(),
  pagesOpen = null,   // (open-list.js) name -> the session's published pages that still list items as not done; default: read the state dir   // (final-accept.js) the manager / owner accepted this session's result as final: no check sends or records anything for it
  proofMode = () => 'off', proofStat,   // (P) proof by risk (proof-risk.js): headless e2e on the deployed URL for a UI fix / feature; manager.json proofRisk
  listBlocked: listBlockedAll = async () => [], blockedMode = () => 'dry',   // (I) blocked is not a wait: dry (journal only) until the owner switches manager.json blockedCheck to live
  othersOf = async () => ({ dirs: [], branches: [] }),   // work that is another session's: { dirs: [their folders], branches: [sent to the lane by others only] }
  lanePendingOf = async () => [],   // the session's lane requests not final yet (queued / running): [{ id, branch, state }]. Their commits are on the way to main.
  ruleOn = () => true,   // the owner's per-line switches (manager.json rulesOff, public/rule-switches.js RULE_LINES)
  summaryMode = () => 'dry',   // (R) the owner's summary: live | dry (journal only) | off (the server passes summaryModeOf(manager.json))
  onAccepted = async () => {},   // (fresh-start.js) an accepted done: mark the session, compacted when the owner's next request arrives (name, doneAt)
  promptTextOf = async () => '',   // the message that started the session's last turn, '' when unknown (the stored goal decides then)
  replyTextOf = async () => '',   // (R) the session's full last reply from its conversation file, '' when it has none (the reader's source)
  prevStatusOf = async () => '',   // the STATUS line of the closing before the last prompt, '' when unknown (goal-check.js noticeShortReplyOf)
  childRows = async () => [],   // (C2) open-children.js rows: the live sessions with their opener
  port = 7777,
  lastMessageAt = () => null,   // when a message last reached this session (ms): a dashboard send, a job notice or a peer; null when unknown
} = {}) {
  // s.plainAnswer (set at the start of a tick): the turn answered a question, so "not started" is the answer, not a missed goal
  const unprovenOf = (s) => (s.plainAnswer ? null : proofWithoutEvidenceOf(s.text));
  const failedDone = (s, goal) => (s.plainAnswer || testerDoneOf(s.name, s.text)?.ok ? null : doneButFailedOf(s.text, goal));   // a tester reporting what failed did its job
  const unaccepted = (list) => async () => (await list()).filter((s) => !skipSession(s.name) && !finalAccepted(s.name));
  const listDone = unaccepted(listDoneAll), listBlocked = unaccepted(listBlockedAll), listSessions = unaccepted(listSessionsAll);
  const stFile = join(stateDir, 'done-check.json');
  const journal = join(stateDir, 'done-check.jsonl');
  const fetchedAt = new Map();   // repo common dir -> ms
  let last = { at: 0, mode: 'off', checked: 0, findings: [] };
  let timer = null, busy = false;

  async function load() { try { return JSON.parse(await readFile(stFile, 'utf8')); } catch { return { told: {} }; } }
  async function save(st) { await mkdir(stateDir, { recursive: true }); await writeFile(stFile, JSON.stringify(st)); }
  async function note(e) { try { await appendFile(journal, JSON.stringify({ at: new Date(now()).toISOString(), ...e }) + '\n'); } catch {} }
  // (R) The screen text only raises the doubt: it misses a good summary in about 1 reply in 6 (146 trial records compared, 2026-11-29), so the
  // full reply decides when there is one. A session with no conversation file keeps the screen's answer.
  async function summaryGapFor(s) {
    const missingOnly = (g) => (g?.missing ? g : null);   // a long block is not pushed back (owner 2026-12-07)
    const onScreen = summaryGapOf(s.text);
    if (!onScreen) return null;
    if (await answerOnlyOf(s)) return null;
    let full = ''; try { full = await replyTextOf(s.name); } catch { /* unreadable: the screen decides */ }
    return missingOnly(full ? summaryGapOf(full) : onScreen);
  }
  // (C, A, R) An answer-only turn (the goal asks for an answer and the reply cites no commit) owes no closing review,
  // no bugs field and no Summary (suggestion 1, session harness-ping, 2026-12-06): the answer is the result.
  // Judged by the turn's own prompt when the conversation file gives it (owner 2026-12-06); a short reply to a lane / judge notice too.
  async function answerOnlyOf(s) {
    let entry = null; try { entry = await Promise.resolve(goalEntryOf(s.name)); } catch { entry = null; }
    let prompt = ''; try { prompt = await promptTextOf(s.name); } catch { prompt = ''; }
    let prev = ''; try { prev = await prevStatusOf(s.name); } catch { prev = ''; }
    return bareTurnOf(s.text, entry, prompt || null, prev || '');
  }
  // (N) The same, plus one cbsession gave the synthetic answer-shaped Done-when row: it may attach a note after `none`
  // in its closing review (suggestion 3, session harness-ping, 2026-12-06).
  async function answersOnlyFor(s) {
    let entry = null; try { entry = await Promise.resolve(goalEntryOf(s.name)); } catch { entry = null; }
    return answersOnlyOf(s.text, entry);
  }
  // (2) Has the goal gate already accepted this done turn? The goal entry keeps `acceptedText` (sha1 of the closing text, as
  // goal-check.js textSigOf) and `acceptedAt` (the done turn's time). A new done line, or a done turn after that time, is a new ask.
  const goalTextSig = (text) => createHash('sha1').update(String(text || '').replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 12);
  async function closedDoneOf(s) {
    if (!s.doneAt || !goalEntryOf) return false;
    let e = null; try { e = await Promise.resolve(goalEntryOf(s.name)); } catch { return false; }
    if (!e?.accepted) return false;
    if (e.acceptedText && e.acceptedText === goalTextSig(s.text)) return true;
    return Number.isFinite(e.acceptedAt) && s.doneAt <= e.acceptedAt + 1000;
  }

  // Commits of a ref not on base (equivalent patches count as merged, stamps ignored). Content that reached main through
  // other commits (a squash, a resolved cherry-pick) counts as merged too: a trial merge into base that is clean and
  // leaves base's tree unchanged means there is nothing left to land.
  async function notOnMainOf(cwd, base, ref) {
    const log = await git(cwd, ['log', '--format=%h%x09%s', '--no-merges', '--cherry-pick', '--right-only', `${base}...${ref}`, '--', '.', ...IGNORED.map((p) => `:(exclude)${p}`)]).catch(() => '');
    const commits = log.split('\n').filter(Boolean).map((l) => { const [sha, ...s] = l.split('\t'); return { sha, subject: s.join('\t') }; });
    if (!commits.length) return commits;
    try {
      const merged = (await git(cwd, ['merge-tree', '--write-tree', base, ref])).split('\n')[0].trim();
      const changed = (await git(cwd, ['diff', '--name-only', base, merged, '--', '.', ...IGNORED.map((p) => `:(exclude)${p}`)])).trim();
      if (merged && !changed) return [];
    } catch {}   // a conflicting trial merge exits non-zero: the commits stand
    return commits;
  }

  // A session's facts minus the branches it has a queued / running lane request for: those commits are on their way to main (a wait).
  async function factsFor(s, opts = {}) {
    let pending = [];
    try { pending = (await lanePendingOf(s.name)) || []; } catch (e) { log.error?.('[done-check] lane pending', s.name, e.message); }
    const onWay = new Set(pending.map((r) => r.branch).filter(Boolean));
    return (await allFactsOf(s.name, s.cwd, s.text, opts)).map((x) => (x.branch && onWay.has(x.branch) && x.notOnMain.length ? { ...x, notOnMain: [] } : x));
  }

  const topOf = async (dir) => (await git(dir, ['rev-parse', '--show-toplevel']).catch(() => '')).trim();
  // The branches of the repo that are checked out in a worktree another session sits in.
  async function branchesIn(cwd, dirs) {
    const out = new Set();
    if (!dirs.size) return out;
    let dir = '';
    for (const l of (await git(cwd, ['worktree', 'list', '--porcelain']).catch(() => '')).split('\n')) {
      if (l.startsWith('worktree ')) dir = l.slice(9);
      else if (l.startsWith('branch refs/heads/') && dirs.has(dir)) out.add(l.slice(18));
    }
    return out;
  }

  // The session's folder, plus the branches and worktree paths its closing text names that exist in that repo. A name in the text is only a
  // candidate: the screen also shows command output, and a tester was told to merge the developer's branch it had listed (2026-11-30).
  async function allFactsOf(name, cwd, text, opts = {}) {
    const own = await factsOf(cwd, opts);
    if (!own) return [];
    const out = [own];
    const { paths, branches } = namedRefs(text, home);
    if (!paths.length && !branches.length) return out;
    let others = null;
    try { others = await othersOf(name); } catch (e) { log.error?.('[done-check] others', name, e.message); }
    const mine = await topOf(cwd);
    const theirDirs = new Set();
    for (const d of new Set(others?.dirs || [])) { const t = await topOf(d); if (t && t !== mine) theirDirs.add(t); }
    const theirBranches = new Set([...(others?.branches || []), ...(await branchesIn(cwd, theirDirs))]);
    for (const p of paths) {
      if (p === cwd || (theirDirs.size && theirDirs.has(await topOf(p)))) continue;
      const f = await factsOf(p, opts).catch(() => null);
      if (f && (f.notOnMain.length || f.uncommitted.length)) out.push({ ...f, where: p });
    }
    const ign = new Set(ignoreBranches());
    const wanted = branches.filter((b) => b !== own.branch && !ign.has(b) && !theirBranches.has(b));
    // One listing for all the words (most are not branches), read now: after factsOf's fetch, and never kept for a later check.
    const refs = new Set(wanted.length ? (await git(cwd, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin']).catch(() => '')).split('\n') : []);
    for (const b of wanted) {
      const ref = [`refs/heads/${b}`, `refs/remotes/origin/${b}`].find((r) => refs.has(r));
      const notOnMain = await notOnMainOf(cwd, own.base, ref);
      if (notOnMain.length) out.push({ branch: b, notOnMain, uncommitted: [] });
    }
    return out;
  }

  // Git facts of a checkout, or null (not a repo, no origin/main).
  // fresh: fetch again unless the last fetch is under REFETCH_MS old (the re-read right before a message).
  async function factsOf(cwd, { fresh = false } = {}) {
    let common;
    try { common = (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim(); } catch { return null; }
    if (now() - (fetchedAt.get(common) || 0) > (fresh ? REFETCH_MS : FETCH_EVERY_MS)) { fetchedAt.set(common, now()); try { await git(cwd, ['fetch', '-q', 'origin']); } catch {} }
    let base = null;
    for (const b of ['origin/main', 'origin/master']) { try { await git(cwd, ['rev-parse', '-q', '--verify', b]); base = b; break; } catch {} }
    if (!base) return null;
    const branch = (await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim();
    // On a long-lived branch, or a detached HEAD that is part of one: nothing to judge (the session did not work here).
    const ign = ignoreBranches();
    if (ign.includes(branch)) return { branch, base, notOnMain: [], uncommitted: [], ignored: true };
    if (branch === 'HEAD') {
      for (const b of ign) for (const r of [`refs/heads/${b}`, `refs/remotes/origin/${b}`]) {
        try { await git(cwd, ['rev-parse', '-q', '--verify', r]); await git(cwd, ['merge-base', '--is-ancestor', 'HEAD', r]); return { branch: null, base, notOnMain: [], uncommitted: [], ignored: true }; } catch {}
      }
    }
    // Uncommitted files only count in a linked worktree: the repo's main checkout is shared by many sessions (three TASK103
    // sessions sat in it with someone else's 10 uncommitted files, 2026-10-15), so its dirt cannot be attributed.
    const gitDir = (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-dir']).catch(() => '')).trim();
    const shared = !gitDir || gitDir === common;
    // The main checkout can be occupied by several sessions. Its commits are
    // not attributable to the session being checked, so never blame them.
    const notOnMain = shared ? [] : await notOnMainOf(cwd, base, 'HEAD');
    const uncommitted = shared ? [] : uncommittedOf(await git(cwd, ['status', '--porcelain', '--untracked-files=no']).catch(() => ''));
    return { branch: branch === 'HEAD' ? null : branch, base, notOnMain, uncommitted };
  }

  async function tick() {
    if (busy) return last;
    busy = true;
    try {
      const m = mode();
      if (m === 'off') return (last = { at: now(), mode: m, checked: 0, findings: [] });
      const touched = new Set();   // sessions pushed in this tick: (F)/(G) wait for the next tick rather than type a second message
      // MESSAGE_HOLD_MS: true while another message is too fresh. The tick then comes back when the first hold ends, not up to pollMs later.
      let retryAt = 0;
      const justHeard = (n) => {
        const at = lastMessageAt(n);
        if (at == null || now() - at >= MESSAGE_HOLD_MS) return false;
        retryAt = Math.min(retryAt || Infinity, at + MESSAGE_HOLD_MS);
        return true;
      };
      // a hold is on purpose: a normal log line, so that an error line is always a real failure
      const sendFailed = (what, name, e) => (e?.held
        ? log.log?.(`[done-check] ${what} held`, name, e.message)
        : log.error?.(`[done-check] send ${what}`, name, e?.message));
      const hold = (why) => Object.assign(new Error(why), { held: true });
      // draftNow is the live pane read, last before typing (s.draft is cached and lags). A held send throws, so nothing is recorded as told
      // and a later tick sends it.
      const send = async (n, x) => {
        touched.add(n);
        if (await heldByDraft(draftNow, n)) throw hold('something is typed in the input box, or the pane cannot be read');
        if (justHeard(n)) throw hold('another message just reached the session');
        return sendRaw(n, x);
      };
      let sessions = await listDone();
      const st = await load();
      // (2) a done the goal gate already accepted is closed: never poll it again (approved suggestion 2, 2026-12-06; 58% of the
      // "Status check:" wakes restated a done line nobody disputed). A later done turn reopens it through a new doneAt / text.
      const everyDone = sessions;   // (C2) also reads accepted dones: a child can finish after its opener's done was accepted
      sessions = (await Promise.all(sessions.map(async (s) => [s, await closedDoneOf(s)]))).filter(([, c]) => !c).map(([s]) => s);
      for (const s of sessions) { let p = ''; try { p = await promptTextOf(s.name); } catch { p = ''; } s.plainAnswer = plainAnswerTurnOf(s.text, p); }
      const live = new Set(sessions.map((s) => s.name));
      for (const n of Object.keys(st.told)) if (!live.has(n)) delete st.told[n];
      const findings = [];
      for (const s of sessions) {
        const f = finding(await factsFor(s), ruleOn);
        if (f) findings.push({ name: s.name, working: s.working, draft: s.draft, ...f });
      }
      const stale = new Set();
      const pr = pressure();
      const quiet = pr.loadPerCore <= MAX_LOAD_PER_CORE && pr.ramAvailPct >= MIN_RAM_AVAIL_PCT;
      let nudged = 0;
      const loadHeld = new Set();   // sessions this tick kept something from because of the host's load
      const noRoom = (n) => { if (!quiet) loadHeld.add(n); return !quiet || nudged >= MAX_NUDGES_PER_TICK; };
      const offers = new Map(sessions.filter((s) => shipOfferOf(s.text)).map((s) => [s.name, s]));
      for (const f of findings) {
        if (offers.has(f.name)) continue;   // (E) below words it for a session that ended on an offer
        if (st.told[f.name] === f.sig || f.working || f.draft) continue;
        if (m === 'dry') { await note({ dry: true, session: f.name, finding: f.text }); continue; }
        if (noRoom(f.name)) continue;   // a later tick tells it
        // Re-read main right before sending (2026-11-28: the lane merged 814bc38 38 s after the check said "not on main"; the check had read an
        // origin/main fetched up to 30 min earlier, while that branch's lane request was running). No message unless a fresh fetch still disagrees.
        const s0 = sessions.find((s) => s.name === f.name);
        const fresh = finding(await factsFor(s0, { fresh: true }), ruleOn);
        if (!fresh) { stale.add(f.name); await note({ session: f.name, finding: f.text, stale: 'agrees after a fresh fetch of main' }); continue; }
        Object.assign(f, fresh);
        if (st.told[f.name] === f.sig) continue;
        try {
          await send(f.name, message(f));
          st.told[f.name] = f.sig; nudged++;
          await note({ session: f.name, finding: f.text });
          await record({ key: `done-check:${f.name}`, title: `${f.name} said done, git disagrees`, body: f.text, url: '/', priority: 'default' });
        } catch (e) { sendFailed('git disagrees', f.name, e); }
      }
      for (let i = findings.length - 1; i >= 0; i--) if (stale.has(findings[i].name)) findings.splice(i, 1);   // git agrees now: the other checks read the line
      // (C) a done STATUS without the closing review segment gets one push per session turn (one done line), while idle, no draft,
      // host not busy; at most REVIEW_PUSHES_PER_DAY per session.
      st.toldReview ||= {};
      for (const n of Object.keys(st.toldReview)) if (!live.has(n)) delete st.toldReview[n];
      const missingReview = [];
      const day = new Date(now()).toISOString().slice(0, 10);
      for (const s of sessions) {
        const cr = closingReviewOf(s.text);
        if (s.doneAt && now() - s.doneAt > REVIEW_MAX_AGE_MS) continue;   // a done turn from before the rule: not reopened
        if (!ruleOn('donecheck.closingReview')) break;   // the owner turned this rule line off
        if (!cr?.missing || s.working || s.draft || findings.some((f) => f.name === s.name) || leftoverItemsOf(s.text).length) continue;
        if (await answerOnlyOf(s)) continue;   // an answer-only turn owes no closing review (suggestion 1, 2026-12-06)
        if (failedDone(s)) continue;   // (F) asks it to restate the line as failed / blocked first: a closing review of a failed goal is noise
        missingReview.push(s.name);
        const sig = createHash('sha1').update(lastStatusLine(s.text)).digest('hex').slice(0, 12);
        const t = st.toldReview[s.name];
        if (t?.sig === sig) continue;   // once per session turn
        const used = t?.day === day ? t.n : 0;
        if (used >= REVIEW_PUSHES_PER_DAY) continue;
        if (m === 'dry') { await note({ dry: true, session: s.name, closingReview: 'missing' }); continue; }
        if (noRoom(s.name)) continue;
        const sumGap = summaryMode() === 'live' && await summaryGapFor(s);   // (R) rides on this push: one message, not two
        try {
          await send(s.name, closingReviewMessage() + (sumGap ? ' Also: ' + summaryMessage().replace(/^Done check: /, '') : ''));
          if (sumGap) { const t0 = (st.toldSummary ||= {})[s.name]; st.toldSummary[s.name] = { sig: summarySig(s.text), day, n: (t0?.day === day ? t0.n : 0) + 1 }; }
          st.toldReview[s.name] = { sig, day, n: used + 1 }; nudged++;
          await note({ session: s.name, closingReview: 'missing', parts: cr.parts });
        } catch (e) { sendFailed('closing review', s.name, e); }
      }
      // (B) a done STATUS that lists leftovers / "not fully confirmed" is sent back to finish them, once per distinct list
      st.toldLeft ||= {}; st.leftCount ||= {};
      for (const n of Object.keys(st.leftCount)) if (!live.has(n)) delete st.leftCount[n];
      for (const n of Object.keys(st.toldLeft)) if (!live.has(n)) delete st.toldLeft[n];
      for (const s of sessions) {
        if (s.working || s.draft) continue;   // never type over an owner's draft
        if (s.doneAt && now() - s.doneAt > REVIEW_MAX_AGE_MS) continue;   // an old done turn is not reopened (sessions in a removed worktree are checked since 2026-11-12)
        const items = leftoverItemsOf(s.text);
        if (!items.length) continue;
        const sig = createHash('sha1').update(items.join('\0')).digest('hex').slice(0, 12);
        if (st.toldLeft[s.name] === sig) continue;
        const cnt = st.leftCount[s.name];
        const used = cnt?.day === day ? cnt.n : 0;
        if (used >= LEFT_PUSHES_PER_DAY) {   // cap reached: report to the manager once, then stay quiet
          if (m !== 'dry' && !cnt.reported) { cnt.reported = true; await record({ key: `done-check-left-cap:${s.name}`, title: `${s.name} keeps stopping with leftovers`, body: items.join(' | ').slice(0, 300), url: '/', priority: 'default' }).catch(() => {}); }
          continue;
        }
        if (m === 'dry') { await note({ dry: true, session: s.name, leftovers: items }); continue; }
        if (noRoom(s.name)) continue;
        try { await send(s.name, leftoversMessage(items)); st.toldLeft[s.name] = sig; st.leftCount[s.name] = { day, n: used + 1, reported: false }; nudged++; await note({ session: s.name, leftovers: items }); }
        catch (e) { sendFailed('leftovers', s.name, e); }
      }
      // (E) an offer / permission question for an authorised step while git shows unfinished work: one push per distinct closing text
      st.toldShip ||= {};
      for (const n of Object.keys(st.toldShip)) if (!live.has(n)) delete st.toldShip[n];
      const shipOffers = [];
      for (const [name, s] of offers) {
        const f = findings.find((x) => x.name === name);
        if (!f || s.working || s.draft) continue;
        shipOffers.push(name);
        const sig = createHash('sha1').update(shipOfferOf(s.text) + '\0' + f.sig).digest('hex').slice(0, 12);
        const t = st.toldShip[name];
        if (t?.sig === sig) continue;
        const used = t?.day === day ? t.n : 0;
        if (used >= SHIP_PUSHES_PER_DAY) continue;
        if (m === 'dry') { await note({ dry: true, session: name, shipOffer: shipOfferOf(s.text) }); continue; }
        if (noRoom(name)) continue;
        try { await send(name, shipOfferMessage(f)); st.toldShip[name] = { sig, day, n: used + 1 }; nudged++; await note({ session: name, shipOffer: shipOfferOf(s.text), finding: f.text }); }
        catch (e) { sendFailed('ship offer', name, e); }
      }
      // (F) STATUS honesty (owner 2026-11-11): a done line whose own words say the goal was not achieved ("anchor not valid ... no v3 was built",
      // "goal not met", "proof is incomplete") gets ONE wake per done line (restate as failed / blocked) and one manager event, never a second push.
      // (G) a done claim of green / pass / proven with no link, run id or frame: one warning per done line. (F) wins over (G) for the same line.
      st.toldHonest ||= {};
      for (const n of Object.keys(st.toldHonest)) if (!live.has(n)) delete st.toldHonest[n];
      const doneButFailed = [], noEvidence = [];
      for (const s of sessions) {
        if (s.doneAt && now() - s.doneAt > REVIEW_MAX_AGE_MS) continue;
        let goal = ''; try { goal = String(await goalOf(s.name) || ''); } catch { goal = ''; }
        const fail = failedDone(s, goal), proof = fail ? null : unprovenOf(s);
        if (!fail && !proof) continue;
        (fail ? doneButFailed : noEvidence).push(s.name);
        if (s.working || s.draft || touched.has(s.name)) continue;   // one push per session per tick: the next tick sends this one
        const sig = createHash('sha1').update(lastStatusLine(s.text)).digest('hex').slice(0, 12);
        if (st.toldHonest[s.name]?.sig === sig) continue;   // once per done line, whatever happens next
        const kind = fail ? 'doneButFailed' : 'proofWithoutEvidence';
        const detail = fail ? fail.hits.map((h) => `${h.label}: ${h.clause}`).join(' | ').slice(0, 300) : proof.claim;
        if (m === 'dry') { await note({ dry: true, session: s.name, [kind]: detail }); st.toldHonest[s.name] = { sig, kind, dry: true }; continue; }
        if (noRoom(s.name)) continue;
        try {
          await send(s.name, fail ? doneButFailedMessage(fail, goal) : proofWithoutEvidenceMessage(proof));
          st.toldHonest[s.name] = { sig, kind }; nudged++;
          await note({ session: s.name, [kind]: detail, goal: goal.slice(0, 160) });
          if (fail) await record({ key: `done-but-failed:${s.name}`, title: `${s.name} said done, its text says the goal was not achieved`, body: `${detail}${goal ? ` · goal: ${goal.slice(0, 160)}` : ''}`, url: '/', priority: 'default' }).catch(() => {});
        } catch (e) { sendFailed('honesty', s.name, e); }
      }
      // (I) blocked is not a wait (owner 2026-11-11 evening): a blocked line that names something running or queued, or lacks tried: / need:, is sent back
      // ONCE per line (deterministic). A line that passes is a manager item as before. Types into sessions, so `blockedCheck` defaults to dry.
      st.toldBlocked ||= {};
      for (const n of Object.keys(st.toldBlocked)) if (!live.has(n) && !(await listBlocked().catch(() => [])).some((b) => b.name === n)) delete st.toldBlocked[n];
      for (const s of await listBlocked().catch(() => [])) {
        const uw = unknownStatusWordOf(s.text);   // a word outside the seven: sent back naming them
        const ff = uw ? null : failedHonestyOf(s.text);   // a failed line without cause: / plan: (owner 2026-11-12): same switch, same once-per-line
        const fx = uw || ff ? null : fixableNeedsManagerOf(s.text);   // a needs-manager asking for a reversible step the session can do (owner 2026-12-03): same switch, same once-per-line
        const bf = uw ? { running: [], missing: [], text: `unknown word: ${uw.word}`, unknown: uw } : ff ? { running: [], missing: ff.missing, text: ff.text, failed: ff } : fx ? { running: [], missing: [], text: fx.text, fixable: fx } : blockedHonestyOf(s.text);
        const jk = bf?.fixable ? 'fixableNeedsManager' : bf?.failed ? 'failedHonesty' : 'blockedHonesty';
        if (!bf) continue;
        const sig = createHash('sha1').update(lastStatusLine(s.text)).digest('hex').slice(0, 12);
        if (st.toldBlocked[s.name]?.sig === sig) continue;
        const detail = `${bf.fixable ? bf.fixable.asks.join('+') : bf.running.join('+') || `lacks ${bf.missing.join(' ')}`}: ${bf.text}`.slice(0, 300);
        const bm = blockedMode();
        if (bm === 'off') continue;
        if (bm === 'dry') { await note({ dry: true, session: s.name, [jk]: detail }); st.toldBlocked[s.name] = { sig, dry: true }; continue; }
        if (s.working || s.draft || touched.has(s.name) || noRoom(s.name)) continue;
        try { await send(s.name, bf.unknown ? unknownStatusWordMessage(bf.unknown) : bf.fixable ? fixableNeedsManagerMessage(bf.fixable) : bf.failed ? failedHonestyMessage(bf.failed) : blockedHonestyMessage(bf)); st.toldBlocked[s.name] = { sig }; nudged++; await note({ session: s.name, [jk]: detail }); }
        catch (e) { sendFailed('blocked honesty', s.name, e); }
      }
      // (D) a lease wait while a healthy equivalent is free: one push; the manager is told on the second distinct stop
      st.toldEq ||= {};
      for (const n of Object.keys(st.toldEq)) if (!live.has(n)) delete st.toldEq[n];
      const waitEq = [];
      for (const s of sessions) {
        if (s.working || s.draft || !waitingOnLeaseStatus(s.text) || acceptedWaitReason(s.text)) continue;
        let eq = null; try { eq = await equivalentOf(s.name); } catch { eq = null; }
        if (!eq?.equivalents?.length) continue;
        waitEq.push(s.name);
        const sig = createHash('sha1').update(lastStatusLine(s.text)).digest('hex').slice(0, 12);
        const t = st.toldEq[s.name];
        if (t?.sig === sig) continue;   // once per stop
        if (m === 'dry') { await note({ dry: true, session: s.name, waitWhileEquivalentFree: eq.ticketId }); continue; }
        if (t?.n >= 2) { if (!t.reported) { t.reported = true; await record({ key: `done-check-eq:${s.name}`, title: `${s.name} keeps waiting on a lease while an equivalent is free`, body: `ticket ${eq.ticketId} on ${eq.env}/${(eq.resources || []).join(',')}; free: ${eq.equivalents.join(', ')}`, url: '/?leases=1', priority: 'default' }).catch(() => {}); } continue; }
        if (noRoom(s.name)) continue;
        try {
          if (t?.n >= 1) { st.toldEq[s.name] = { sig, n: t.n + 1, reported: true }; await record({ key: `done-check-eq:${s.name}`, title: `${s.name} keeps waiting on a lease while an equivalent is free`, body: `ticket ${eq.ticketId} on ${eq.env}/${(eq.resources || []).join(',')}; free: ${eq.equivalents.join(', ')}`, url: '/?leases=1', priority: 'default' }).catch(() => {}); await note({ session: s.name, waitWhileEquivalentFree: eq.ticketId, told: 'manager' }); continue; }
          await send(s.name, equivalentWaitMessage(eq));
          st.toldEq[s.name] = { sig, n: 1, reported: false }; nudged++;
          await note({ session: s.name, waitWhileEquivalentFree: eq.ticketId, equivalents: eq.equivalents });
        } catch (e) { sendFailed('equivalent wait', s.name, e); }
      }
      // (H) goal check (owner 2026-11-11, goal-check.js): a done line that passed every check above is asked the owner's question once
      // ("Goal as given: ... Did you reach it?"); the next done turn is the reply, accepted only with the goal restated and evidence. 2+ filed
      // leftovers in the touched area are sent back first (fix-first). Max 2 bounces per session per day, then the manager is told.
      // (J) first: a done line while a fact says running / waiting is not done; the goal question is not asked of it (live), the session is told once.
      const stateWait = new Set();
      if (stopFacts && stateMode() !== 'off') {
        st.toldState ||= {};
        for (const s of sessions) {
          if (lastStatusOf(s.text)?.kind !== 'done') continue;
          let c = null; try { c = computeStopState({ said: 'done', facts: await stopFacts(s.name, { said: 'done', text: lastStatusOf(s.text)?.text || '' }) }); } catch { continue; }
          if (!c.mismatch) continue;
          const sig = createHash('sha1').update(lastStatusLine(s.text)).digest('hex').slice(0, 12);
          if (stateMode() === 'live') stateWait.add(s.name);
          if (st.toldState[s.name]?.sig === sig) continue;
          if (stateMode() === 'dry') { await note({ dry: true, session: s.name, doneWhile: c.computed, reasons: c.reasons }); st.toldState[s.name] = { sig, dry: true }; continue; }
          if (s.working || s.draft || touched.has(s.name) || noRoom(s.name)) continue;
          try { await send(s.name, doneWhileMessage(c)); st.toldState[s.name] = { sig }; nudged++; await note({ session: s.name, doneWhile: c.computed, reasons: c.reasons }); }
          catch (e) { sendFailed('done-while', s.name, e); }
        }
      }
      // (C2) close what you opened (owner 2026-12-28, open-children.js): a done line while a session this one opened is finished and still
      // open is sent back ONCE per child, with the park call. Until it was told, the goal question (stateWait) is not asked. An accepted done
      // is woken only when none of its children still works, so a batch costs one message. A failed read says nothing: it never blocks a turn.
      st.toldChildren ||= {};
      if (ruleOn('donecheck.openChildren')) {
        let rows = [], alive = null;
        try { rows = await childRows(); alive = new Set(rows.map((r) => r.name)); } catch (e) { log.error?.('[done-check] open children', e.message); }
        if (alive) for (const n of Object.keys(st.toldChildren)) {
          if (!alive.has(n)) delete st.toldChildren[n];
          else st.toldChildren[n] = st.toldChildren[n].filter((c) => alive.has(c));   // a closed child's name may be used again
        }
        for (const s of everyDone) {
          if (lastStatusOf(s.text)?.kind !== 'done' || (s.doneAt && now() - s.doneAt > REVIEW_MAX_AGE_MS)) continue;
          const { finished, working } = openChildrenOf(s.name, rows);
          const fresh = finished.filter((c) => !(st.toldChildren[s.name] || []).includes(c));
          if (!fresh.length || (!sessions.includes(s) && working.length)) continue;
          if (m === 'dry') { await note({ dry: true, session: s.name, openChildren: finished }); continue; }
          stateWait.add(s.name);
          if (s.working || s.draft || touched.has(s.name) || noRoom(s.name)) continue;
          try { await send(s.name, openChildrenMessage(finished, port)); st.toldChildren[s.name] = finished; nudged++; await note({ session: s.name, openChildren: finished }); }
          catch (e) { sendFailed('open children', s.name, e); }
        }
      }
      // (K) goal first, verification last (owner 2026-11-11, docs/GOAL-RULE.md): a done line needs a `Verification:` block with one row per stored Done-when line,
      // same count and numbering, every row pass. A done line that only refuses is live whatever `doneCheck` says is dry; the rows are journalled.
      const verified = new Set(), verifyBounced = new Set(), followUps = new Set();
      st.toldVerify ||= {};
      for (const s of sessions) {
        if (s.working || s.draft || touched.has(s.name) || stateWait.has(s.name)) continue;
        if (s.doneAt && now() - s.doneAt > REVIEW_MAX_AGE_MS) continue;
        if (isBareStatus(s.text)) { let ints = []; try { ints = await integrationsOf(s.name); } catch { ints = []; } if (laneFollowUp(s.text, ints)) { verified.add(s.name); followUps.add(s.name); continue; } }
        let entry = null; try { entry = await goalEntryOf(s.name); } catch { entry = null; }
        const td = testerDoneOf(s.name, s.text);
        // a question asked later in a session that had a task is judged by its own prompt: an answer-only turn owes no Verification rows
        // for the earlier task's Done-when lines (owner 2026-12-06: session firetvvega was asked 6 rows for a "how would we" question)
        if (!td && await answerOnlyOf(s)) continue;   // skipped, not passed: the earlier task's box stays open
        const v = td ? { ok: td.ok, passed: td.ok ? 1 : 0, total: 1, problems: td.ok ? [] : [td.problem] } : verificationOf(s.text, entry?.parts || []);
        if (!v) continue;
        const sig = createHash('sha1').update(lastStatusLine(s.text)).digest('hex').slice(0, 12);
        if (v.ok) { verified.add(s.name); if (st.toldVerify[s.name]?.sig !== sig) { st.toldVerify[s.name] = { sig, ok: true }; await note({ session: s.name, verification: { passed: v.passed, total: v.total } }); } continue; }
        verifyBounced.add(s.name);
        if (st.toldVerify[s.name]?.sig === sig) continue;
        if (m === 'dry') { await note({ dry: true, session: s.name, verification: { passed: v.passed, total: v.total }, problems: v.problems }); st.toldVerify[s.name] = { sig, dry: true }; continue; }
        if (noRoom(s.name)) continue;
        try { await send(s.name, td ? testerDoneMessage(td) : verificationMessage(v, entry.parts)); st.toldVerify[s.name] = { sig }; nudged++; await note({ session: s.name, verification: { passed: v.passed, total: v.total }, problems: v.problems }); }
        catch (e) { sendFailed('verification', s.name, e); }
      }
      // (L) time box (owner 2026-11-11): at 100% of the stored box ONE wake ("write Verification as it stands and end failed / needs-manager"); 30 min later, when the
      // session is still going, ONE manager item. Never kills or closes a session. timeBoxMode dry (default) journals only.
      // An accepted done closes the box of that task (closeBox below, kept by the goal's `at`): a later "STATUS: acknowledged" must not reopen it.
      st.toldBox ||= {};
      const TIMEBOX_GRACE_MS = 30 * 60e3, tbMode = timeBoxMode();
      if (tbMode !== 'off') for (const s of await listSessions().catch(() => [])) {
        let e = null; try { e = await goalEntryOf(s.name); } catch { e = null; }
        const startAt = Date.parse(e?.at || ''), box = e?.timeBoxMs;
        if (!box || !Number.isFinite(startAt) || now() - startAt < box) continue;
        const queued = laneWaitOf(laneQueueOf(s.name), startAt, now(), box);
        if (now() - startAt - queued < box) continue;
        const spent = { boxMin: Math.round(box / 6e4), elapsedMin: Math.round((now() - startAt) / 6e4), ...(queued >= 6e4 ? { laneWaitMin: Math.round(queued / 6e4) } : {}) };
        const tb = (st.toldBox[s.name] ||= {});
        if (tb.accepted === e.at) continue;
        const ended = /^(?:done|failed|needs-manager|needs-starter|needs-owner)$/i.test(lastStatusOf(s.text || '')?.kind || '');
        if (!tb.woke) {
          if (tbMode === 'dry') { tb.woke = now(); tb.dry = true; await note({ dry: true, session: s.name, timeBox: 'reached', ...spent }); continue; }
          // never into a finished session (the box only applies while work runs) nor over a draft the owner typed (bug-d84aa71b); the cached stall.draft
          // can lag, so the pane is read again right before the send (a failed read counts as a draft).
          if (/^done$/i.test(lastStatusOf(s.text || '')?.kind || '') || noRoom(s.name)) continue;
          if (s.draft || await heldByDraft(draftNow, s.name)) {
            await note({ session: s.name, timeBox: 'skipped-draft' });
            sendFailed('time box', s.name, hold('something is typed in the input box, or the pane cannot be read'));
            continue;
          }
          try { await send(s.name, timeBoxWakeMessage(box)); tb.woke = now(); nudged++; await note({ session: s.name, timeBox: 'wake', ...spent }); }
          catch (err) { sendFailed('time box', s.name, err); }
        } else if (!tb.mgr && !ended && now() - tb.woke >= TIMEBOX_GRACE_MS) {
          tb.mgr = now();
          await note({ ...(tb.dry ? { dry: true } : {}), session: s.name, timeBox: 'manager-item', boxMin: Math.round(box / 6e4) });
          if (!tb.dry) await record({ key: `time-box:${s.name}`, title: `${s.name} is past its time box (${Math.round(box / 6e4)} min) and keeps going`, body: `woken once ${Math.round((now() - tb.woke) / 6e4)} min ago; the manager or the owner extends or stops it${e?.goal ? ` · goal: ${String(e.goal).slice(0, 160)}` : ''}`, url: '/', priority: 'default' }).catch(() => {});
        }
      }
      // (N) done only with nothing open (owner 2026-11-12): a done line whose closing review lists leftovers (filed ids too) or anything unverified is sent back
      // once per line. It comes after (B) / (C) / (F) / (G) / (K) (one push per session per tick) and before the goal question, which is not asked of such a line.
      // Two or more filed ids are left to the fix-first push of the goal check, which names each bug's reason.
      st.toldOpen ||= {};
      for (const n of Object.keys(st.toldOpen)) if (!live.has(n)) delete st.toldOpen[n];
      const openDone = new Set();
      for (const s of sessions) {
        const ao = await answersOnlyFor(s);   // a reply that only answers a question may attach a note after `none` (suggestion 3, 2026-12-06)
        if (!ruleOn('donecheck.openItems')) break;   // the owner turned this rule line off (2026-12-06: no manager to record accept_final)
        // owner 2026-12-27: a "Not done yet" list in the reply or on a page this session published holds the done too (open-list.js)
        const dw = doneWithOpenOf(s.text, { elsewhere: handedOff(s.name), answerOnly: ao });
        const ol = dw ? null : openListFinding(openListOf(s.text), String(s.name).startsWith(TESTER_PREFIX) ? [] : (pagesOpen || ((n) => sessionPagesOpen(stateDir, n)))(s.name));
        const od = dw || ol;
        const sig = createHash('sha1').update(lastStatusLine(s.text) + (ol ? JSON.stringify(ol.open) : '')).digest('hex').slice(0, 12);
        if (!od) {   // open only on its face: its bugs are claimed elsewhere. Remembered, so a claim that later expires never wakes this accepted line.
          if (doneWithOpenOf(s.text, { answerOnly: ao })) st.toldOpen[s.name] = { sig, handedOff: true };
          continue;
        }
        if (st.toldOpen[s.name]?.sig === sig && st.toldOpen[s.name].handedOff) continue;
        if (od.ids >= 2 && od.open.length === 1) continue;
        openDone.add(s.name);
        if (s.working || s.draft || touched.has(s.name) || stateWait.has(s.name) || verifyBounced.has(s.name) || findings.some((f) => f.name === s.name)) continue;
        if (s.doneAt && now() - s.doneAt > REVIEW_MAX_AGE_MS) continue;
        if (leftoverItemsOf(s.text).length || closingReviewOf(s.text)?.missing || failedDone(s) || unprovenOf(s)) continue;   // they spoke about this line
        if (st.toldOpen[s.name]?.sig === sig) continue;
        if (m === 'dry') { await note({ dry: true, session: s.name, doneWithOpen: od.open }); st.toldOpen[s.name] = { sig, dry: true }; continue; }
        if (noRoom(s.name)) continue;
        try { await send(s.name, od.list ? openListMessage(od) : doneWithOpenMessage(od, { tester: String(s.name).startsWith(TESTER_PREFIX) })); st.toldOpen[s.name] = { sig }; nudged++; await note({ session: s.name, doneWithOpen: od.open }); }
        catch (e) { sendFailed('done-with-open', s.name, e); }
      }
      // (O) release note and bug record after a code fix: one push per done line (see evidenceGapOf); runs after (N), before the goal question.
      st.toldEvidence ||= {};
      for (const n of Object.keys(st.toldEvidence)) if (!live.has(n)) delete st.toldEvidence[n];
      st.bugRecorded ||= {};
      for (const n of Object.keys(st.bugRecorded)) if (!live.has(n)) delete st.bugRecorded[n];
      const evidenceOpen = new Set();
      for (const s of sessions) {
        if (!closingReviewOf(s.text) || closingReviewOf(s.text).missing || s.working || s.draft || touched.has(s.name) || stateWait.has(s.name) || verifyBounced.has(s.name) || openDone.has(s.name) || findings.some((f) => f.name === s.name)) continue;
        if (s.doneAt && now() - s.doneAt > REVIEW_MAX_AGE_MS) continue;
        if (leftoverItemsOf(s.text).length || failedDone(s) || unprovenOf(s)) continue;
        if (await answerOnlyOf(s)) continue;   // an answer-only turn shipped nothing: no release note for code an earlier turn merged (2026-12-06)
        let g = null;
        let ints = [];
        try {
          ints = await integrationsOf(s.name);
          g = evidenceGapOf(s.text, ints, await goalOf(s.name).catch(() => ''), { since: (await Promise.resolve(goalEntryOf(s.name)).catch(() => null))?.since, recorded: st.bugRecorded[s.name] || [] });
        } catch (e) { log.error?.('[done-check] evidence', s.name, e.message); }
        // a done line with no bug gap covers every integration merged so far: a later done line is not asked about them again
        if (!g?.bug) st.bugRecorded[s.name] = [...new Set([...(st.bugRecorded[s.name] || []), ...(ints || []).map((i) => i?.id).filter(Boolean)])].slice(-200);
        if (g && !ruleOn('donecheck.releaseNote')) g = { ...g, releaseNote: [] };   // the owner's per-line switches
        if (g && !ruleOn('donecheck.bugRecord')) g = { ...g, bug: null };
        if (g && !g.releaseNote.length && !g.bug) g = null;
        if (!g) continue;
        evidenceOpen.add(s.name);
        const sig = createHash('sha1').update(JSON.stringify(g)).digest('hex').slice(0, 12);   // once per gap, not per rewritten line
        if (st.toldEvidence[s.name]?.sig === sig) continue;
        if (m === 'dry') { await note({ dry: true, session: s.name, evidenceGap: g }); st.toldEvidence[s.name] = { sig, dry: true }; continue; }
        if (noRoom(s.name)) continue;
        try { await send(s.name, evidenceGapMessage(g)); st.toldEvidence[s.name] = { sig }; nudged++; await note({ session: s.name, evidenceGap: g }); }
        catch (e) { sendFailed('evidence gap', s.name, e); }
      }
      // (Q) a closing text that claims deployed / live for an integration that is still pending (host restart deferred behind a lease): one push
      // per set of pending integrations; wording and detection in deploy-live.js (claimsLive, claimMessage).
      st.toldLive ||= {};
      for (const n of Object.keys(st.toldLive)) if (!live.has(n)) delete st.toldLive[n];
      for (const s of sessions) {
        if (s.working || s.draft || touched.has(s.name) || !claimsLive(s.text)) continue;
        if (s.doneAt && now() - s.doneAt > REVIEW_MAX_AGE_MS) continue;
        let items = [];
        try { items = await pendingLiveOf(s.name); } catch (e) { log.error?.('[done-check] pending live', s.name, e.message); }
        if (!items.length) continue;
        const sig = items.map((i) => i.id).sort().join(',');
        if (st.toldLive[s.name] === sig) continue;
        if (m === 'dry') { await note({ dry: true, session: s.name, claimsLiveWhilePending: sig }); st.toldLive[s.name] = sig; continue; }
        if (noRoom(s.name)) continue;
        try { await send(s.name, claimMessage(items)); st.toldLive[s.name] = sig; nudged++; await note({ session: s.name, claimsLiveWhilePending: sig }); }
        catch (e) { sendFailed('not-live', s.name, e); }
      }
      // (P) proof by risk (proof-risk.js, owner 2026-11-25): a UI fix / feature needs a headless run on the deployed URL; cosmetic needs none. ONE push per
      // done line; a second distinct miss goes to the manager, not to the session. Counts as evidenceOpen so the goal question waits.
      st.toldProof ||= {};
      for (const n of Object.keys(st.toldProof)) if (!live.has(n)) delete st.toldProof[n];
      const pm = proofMode();
      if (pm !== 'off') for (const s of sessions) {
        if (!closingReviewOf(s.text) || closingReviewOf(s.text).missing || s.working || s.draft || touched.has(s.name) || stateWait.has(s.name) || verifyBounced.has(s.name) || openDone.has(s.name) || evidenceOpen.has(s.name) || findings.some((f) => f.name === s.name)) continue;
        if (s.doneAt && now() - s.doneAt > REVIEW_MAX_AGE_MS) continue;
        if (leftoverItemsOf(s.text).length || failedDone(s) || unprovenOf(s)) continue;
        let g = null;
        try { g = proofGapOf(s.text, ofThisRound(await integrationsOf(s.name), (await Promise.resolve(goalEntryOf(s.name)).catch(() => null))?.since), { goal: await goalOf(s.name).catch(() => ''), home, ...(proofStat ? { statMtime: proofStat } : {}) }); } catch (e) { log.error?.('[done-check] proof risk', s.name, e.message); }
        if (!g) continue;
        if (pm === 'live') evidenceOpen.add(s.name);
        const sig = createHash('sha1').update(JSON.stringify([g.risk, g.missing])).digest('hex').slice(0, 12);
        const told = st.toldProof[s.name];
        if (told?.sig === sig) continue;
        if (pm === 'dry') { await note({ dry: true, session: s.name, proofGap: g }); st.toldProof[s.name] = { sig, dry: true }; continue; }
        if (told && !told.dry) {   // asked once already and the next line still misses: the manager hears it, the session is not pushed again
          if (!told.reported) { told.reported = true; await note({ session: s.name, proofGap: g, manager: true }); await record({ key: `proof-risk:${s.name}`, title: `${s.name} says done on a UI ${g.risk} without a deployed-site browser check`, body: `still missing after one push: ${g.missing.join('; ')}`.slice(0, 300), url: '/', priority: 'default' }).catch(() => {}); }
          continue;
        }
        if (noRoom(s.name)) continue;
        try { await send(s.name, proofGapMessage(g)); st.toldProof[s.name] = { sig }; nudged++; await note({ session: s.name, proofGap: g }); }
        catch (e) { sendFailed('proof gap', s.name, e); }
      }
      // (R) the owner's summary: a closing turn (done / failed / blocked / needs-*) with no `Summary:` block or a too long one gets one push per
      // distinct STATUS line, at most SUMMARY_PUSHES_PER_DAY a day, while idle and the host is quiet. The first run only records the lines it finds,
      // so the rollout never reopens an old turn. The manager is not listed (listSessions). dry (default) journals once per line.
      const missingSummary = [], sm = summaryMode();
      if (sm !== 'off') {
        st.toldSummary ||= {};
        let all = []; try { all = await listSessions(); } catch { all = []; }
        const names = new Set(all.map((s) => s.name));
        for (const n of Object.keys(st.toldSummary)) if (!names.has(n)) delete st.toldSummary[n];
        const first = !st.summarySince;
        for (const s of all) {
          const gap = await summaryGapFor(s);
          if (!gap) continue;
          const sig = summarySig(s.text), t = st.toldSummary[s.name];
          if (first) { st.toldSummary[s.name] = { sig, day, n: 0, baseline: true }; continue; }
          missingSummary.push(s.name);
          if (t?.sig === sig || s.working || s.draft || touched.has(s.name)) continue;
          if (s.remote) continue;   // another machine's session: listed, but there is no pane to type into, so a send would fail on every tick
          const used = t?.day === day ? t.n : 0;
          if (used >= SUMMARY_PUSHES_PER_DAY) continue;
          if (justHeard(s.name)) continue;   // not recorded as told: a later tick asks
          if (sm === 'dry') { st.toldSummary[s.name] = { sig, day, n: used, dry: true }; await note({ dry: true, session: s.name, summary: gap }); continue; }
          if (noRoom(s.name)) continue;
          try { await send(s.name, summaryMessage()); st.toldSummary[s.name] = { sig, day, n: used + 1 }; nudged++; await note({ session: s.name, summary: gap }); }
          catch (e) { sendFailed('summary', s.name, e); }
        }
        if (first) st.summarySince = new Date(now()).toISOString();
      }
      const goalCheck = { asked: [], bounced: [], accepted: [], capped: [] };
      const closeBox = async (name) => {
        let e = null; try { e = await goalEntryOf(name); } catch {}
        if (!e?.timeBoxMs || !e.at || st.toldBox[name]?.accepted === e.at) return;
        (st.toldBox[name] ||= {}).accepted = e.at;
        await note({ session: name, timeBox: 'closed-by-accepted-done' });
      };
      const askQuiet = pr.loadPerCore <= ASK_MAX_LOAD_PER_CORE && pr.ramAvailPct >= MIN_RAM_AVAIL_PCT;
      let asks = 0;
      if (goalGate) {
        // forget only sessions that are gone: `live` holds the done ones, and a session busy writing its reply lost its state and was asked again
        let panes = null; try { panes = await liveNames(); } catch {}
        if (panes) await goalGate.forget(new Set([...live, ...panes])).catch(() => {});
        for (const s of sessions) {
          if (s.working || s.draft || touched.has(s.name) || stateWait.has(s.name) || verifyBounced.has(s.name) || openDone.has(s.name) || evidenceOpen.has(s.name) || findings.some((f) => f.name === s.name)) continue;
          const rowsPass = verified.has(s.name);   // every Done-when row passes with its evidence: the Verification block is the owner's question answered
          if (rowsPass) goalCheck.accepted.push(s.name);
          if (s.doneAt && now() - s.doneAt > REVIEW_MAX_AGE_MS) continue;   // an old done turn is not reopened by the rollout
          if (leftoverItemsOf(s.text).length || (!s.plainAnswer && closingReviewOf(s.text)?.missing) || failedDone(s) || unprovenOf(s)) continue;   // (B)/(C)/(F)/(G) first
          if (rowsPass || s.plainAnswer) { await closeBox(s.name); try { await onAccepted(s.name, s.doneAt); } catch {} }
          if (followUps.has(s.name)) continue;   // a bare done after its merge: the reflection was answered in the waiting turn
          if (m === 'dry') continue;
          const room = quiet && nudged < MAX_NUDGES_PER_TICK, askRoom = askQuiet && asks < MAX_ASKS_PER_TICK;
          if (!room && !askRoom) { if (!askQuiet) loadHeld.add(s.name); continue; }   // nothing is recorded until it is sent: a later tick asks
          if (!goalGate.waiting?.(s.name) && justHeard(s.name)) continue;   // a reply is graded at once: nothing is typed when it passes, and send() still holds a bounce
          let d = null;
          try { d = await goalGate.evaluate(rowsPass ? { ...s, verified: true } : s); } catch (e) { log.error?.('[done-check] goal gate', s.name, e.message); }
          if (!d) continue;
          if (d.kind === 'accepted') { goalCheck.accepted.push(s.name); await closeBox(s.name); try { await onAccepted(s.name, s.doneAt); } catch {} }
          if (d.kind === 'capped') { goalCheck.capped.push(s.name); continue; }
          if (d.message && !d.dry && d.bounce && !quiet) loadHeld.add(s.name);
          if (!d.message || d.dry || (d.bounce && !room)) continue;
          try { await send(s.name, d.message); await goalGate.sent(s.name, d); if (d.bounce || !askRoom) nudged++; else asks++; (d.bounce ? goalCheck.bounced : d.kind === 'ask' ? goalCheck.asked : goalCheck.accepted).push(s.name); }
          catch (e) { sendFailed('goal check', s.name, e); await goalGate.unsent?.(s.name, d); }
        }
      }
      // kept for loadHeldOf; journalled when a hold starts, not on every tick of it
      st.loadHeld ||= {};
      for (const [n, at] of Object.entries(st.loadHeld)) if (now() - at.at(-1) > LOAD_HELD_KEEP_MS) delete st.loadHeld[n];
      for (const n of loadHeld) {
        const at = (st.loadHeld[n] ||= []);
        if (!at.length || now() - at.at(-1) > 2 * pollMs) await note({ session: n, held: 'host busy', loadPerCore: Math.round(pr.loadPerCore * 100) / 100, ramAvailPct: Math.round(pr.ramAvailPct) });
        at.push(now());
        if (at.length > LOAD_HELD_MAX) at.shift();
      }
      await save(st);
      if (retryAt) soon(Math.max(0, retryAt - now()));
      return (last = { at: now(), mode: m, checked: sessions.length, goalCheck, doneButFailed, proofWithoutEvidence: noEvidence, shipOffers, waitingWhileEquivalentFree: waitEq, missingClosingReview: missingReview, missingSummary, summaryMode: sm, findings: findings.map(({ name, text }) => ({ name, text })), held: quiet ? null : 'host busy' });
    } catch (e) {
      log.error?.('[done-check]', e.message);
      return (last = { ...last, at: now(), error: e.message });
    } finally { busy = false; }
  }

  // a session has just finished and waits for its question: one early check, never closer than SOON_GAP_MS to the last one
  let soonTimer = null, soonDue = 0;
  function soon(delayMs = SOON_MS) {
    const wait = Math.max(delayMs, (last.at || 0) + SOON_GAP_MS - now()), due = now() + wait;
    if (soonTimer && soonDue <= due) return;   // one pending check, the earliest wins: a hold's retry must not push a finished turn's question back
    clearTimeout(soonTimer);
    soonDue = due;
    soonTimer = setTimeout(() => { soonTimer = null; tick(); }, wait);
    soonTimer.unref?.();
  }
  return {
    tick,
    soon,
    snapshot: () => last,
    // the checks held back from a session by the host's load since a time -> { n, first, last } (ms), or null
    async loadHeldOf(name, since = 0) {
      const at = ((await load()).loadHeld?.[name] || []).filter((t) => t >= since);
      return at.length ? { n: at.length, first: at[0], last: at.at(-1) } : null;
    },
    start(firstDelayMs = 4 * 60 * 1000) { if (timer) return; setTimeout(() => tick(), firstDelayMs).unref?.(); timer = setInterval(() => tick(), pollMs); timer.unref?.(); },
    stop() { clearInterval(timer); clearTimeout(soonTimer); timer = null; soonTimer = null; },
  };
}
