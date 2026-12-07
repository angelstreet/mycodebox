// STATUS honesty (owner, 2026-11-11): "done and goal not achieved should not be a done status: it should be blocked or failure, which means
// the agent needs help and the manager should look at it." opus-openexit ended `STATUS: done — anchor not valid on stb4 today, so v2 stays and
// no v3 was built`; task208-pick5 called radio "green" from success flags with no playback evidence. Closed vocabulary (docs/REFERENCE.md
// "STATUS vocabulary"):
//   STATUS: done — <what> · goal: achieved · evidence: <links / run ids / frames>   only when the task's goal was achieved
//   STATUS: failed — goal not achieved: <why> · tried: <list>                         the agent needs help: a manager item, never parked as finished
//   STATUS: waiting: <integration / deploy id, lease ticket, own job, worker names, a time> | blocked: <what stops you> · tried: <list> · need: <manager action> | needs-owner: <floor item> | needs-manager: <ask> | needs-starter: <ask for the session that started you>
// Pure functions only; done-check.js wakes the session, server.js / manager.js route `failed` like needs-manager.

// ---- the task goal ----
// cbsession writes the prompt to ~/handovers/<name>.prompt.md behind its own preamble (Ship rule, worktree line, found-bug and closing review
// rules). The goal is an explicit `Goal:` line when there is one, else the first line of the task text (a `# Task: ...` heading or the first sentence).
const PREAMBLE_RE = /^(?:you are picking up work|ship rule\b|ship rule \(|your worktree is ready|first command|a bug you find|closing review before|bug outside your scope|public repos?\b)/i;
// A machine message is never a goal (2026-11-12): hook feedback, a task notification, an image marker, a continuation summary. The goal check quoted
// "Goal as given: Stop hook feedback:" to a Mac session and accepted a done line about a side request (pause 5 deployments) while its real task was open.
export const MACHINE_TEXT_RE = /^(?:stop hook feedback\b|<|\[image\b|\[system notification\b|\[request interrupted\b|this session is being continued\b|caveat:)/i;
// A typed prompt is often one sentence wrapped over several lines ("read", then an indented path, then "and explain ...").
// The first line alone is not the goal there: session modelB (2026-12-06) stored the single word "read", so the goal check
// had nothing to compare a reply with. The goal is the first paragraph, joined, before its first sentence is taken.
const NEW_LINE_RE = /^(?:#|[-*•]\s|\(?\d+[.)]\s)|\b(?:Done when|Time box|Read first|Owner|Context|Do in order|Goal)\s*:/i;
const WRAP_START_RE = /^(?:[a-z(]|~\/|\/)/;
function firstParagraphOf(lines, from) {
  if (/^#/.test(lines[from])) return lines[from];   // a markdown heading is the whole line it is written on
  const out = [lines[from]];
  for (let i = from + 1; i < lines.length && out.length < 12; i++) {
    const joined = out.join(' ');
    if (/[.!?]$/.test(joined) || !lines[i]) break;          // a complete sentence or a blank line ends the paragraph
    const bare = lines[i].replace(/^[#*_>\s-]+/, '');
    if (NEW_LINE_RE.test(bare) || PREAMBLE_RE.test(bare) || MACHINE_TEXT_RE.test(lines[i])) break;
    if (/^(?:#|[-*•]\s)/.test(lines[i]) || (joined.split(/\s+/).length >= 4 && !WRAP_START_RE.test(lines[i]))) break;   // a new sentence, not a wrap
    out.push(lines[i]);
  }
  return out.join(' ');
}
// A prompt that quotes another session's transcript carries that session's `Goal:` line after its `STATUS:` line. The task is what the
// person wrote before it (session ai-check-tirgger, 2026-12-06: asked about a goal pasted into a question).
export function ownTextOf(prompt) {
  const t = String(prompt || ''), quoted = /^[ \t]*STATUS:[ \t]*(?:done|running|waiting|needs-\w+|blocked|failed)\b[ \t]*[—:-]/m.exec(t);
  return quoted && /^[ \t*_#>]*goal[ \t]*:/im.test(t.slice(quoted.index)) && t.slice(0, quoted.index).trim() ? t.slice(0, quoted.index) : t;
}
export function goalOf(prompt) {
  const lines = ownTextOf(prompt).split('\n').map((l) => l.trim());
  const g = lines.find((l) => /^(?:[*_#>\s]*)goal\s*:/i.test(l));
  if (g) return clip(g.replace(/^(?:[*_#>\s]*)goal\s*:\s*/i, ''), 2000);   // a written Goal is kept whole: the tester brief quotes it
  const at = lines.findIndex((l) => l && !PREAMBLE_RE.test(l.replace(/^[#*_>\s]+/, '')));
  if (at < 0 || MACHINE_TEXT_RE.test(lines[at])) return '';
  const t = firstParagraphOf(lines, at).replace(/^#+\s*/, '').replace(/^(?:task|job)\s*:\s*/i, '');
  return clip((/^(.{20,}?[.!?])(?=\s+[A-Z"'(\[]|$)/.exec(t) || [, t])[1]);
}
import { lastStatus, headlineOf, unmark, STATUS_WORDS, STATUS_WORD_SET, TABLE_WORDS } from './public/status-line.js';
// A limit on wording that can reach a tester's brief says that it cut: ends on a whole word with CUT_MARK, never longer than max.
// (2026-11-30: a suggestion stopped at "which you already have, but it'" and read as the whole line)
export const CUT_MARK = ' … [cut]';
export function markCut(s, max) {
  const t = String(s || '');
  if (t.length <= max) return t;
  const head = t.slice(0, max - CUT_MARK.length + 1), sp = head.lastIndexOf(' ');
  return `${(sp > max / 2 ? head.slice(0, sp) : head.slice(0, -1)).trimEnd()}${CUT_MARK}`;
}
const clip = (s, max = 300) => markCut(unmark(s).replace(/\s+/g, ' ').trim(), max);

// ---- the last STATUS line and its claim part: public/status-line.js (shared with the reader) ----
export { lastStatus, headlineOf };
const DONE_KINDS = new Set(['done', 'ok', 'complete', 'completed', 'finished', 'shipped']);
const segmentOf = (statusText, key) => (new RegExp(`\\b${key}\\s*[:=]?\\s+(.+?)(?=\\s[·|;]\\s|$)`, 'i').exec(unmark(statusText)) || [])[1] || '';

// ---- (1) done but the goal was not achieved ----
// Strong: the agent's own words say the goal failed. Fires whatever the goal is.
const STRONG = [
  ['goal not achieved', /\b(?:goal|aim|objective)s? (?:was |is |were )?not (?:achieved|met|reached)\b|\bnot achieved\b/i],
  ['did not achieve', /\bdid(?: not|n'?t) (?:achieve|work|pass|succeed|reproduce|land)\b/i],
  ['not valid', /\bnot valid\b|\binvalid(?:ated)?\b(?! (?:input|json|token|cache))/i],
  ['no X was built', /\bno \w+(?:[ -]\w+)? (?:was|were|got|has been|have been) (?:built|created|made|published|shipped|merged|produced|delivered|fixed|started)\b/i],
  ['nothing built', /\bnothing (?:was |got |has been )?(?:built|fixed|shipped|merged|published|delivered|achieved)\b/i],
  ['0 of N', /(?<![\d.])0\s*(?:of|\/)\s*[1-9]\d*\b(?!\s*(?:fail|error|red|regress))/i],
  ['failed N/N', /\bfail(?:ed|s)?\s+(\d+)\s*(?:of|\/)\s*\1\b/i],
  ['could not', /\b(?:could not|couldn'?t|was unable to|were unable to|unable to)\b/i],
  ['incomplete', /\b(?:proof|goal|run|check|validation|test|measurement)s? (?:is|was|are|were|remains?|stays?) (?:still )?(?:incomplete|unfinished|partial)\b/i],
  ['still failing', /\bstill (?:fails|failing|broken|red|not working|does not work)\b/i],
  ['gave up', /\b(?:gave up|abandoned)\b/i],
  // owner 2026-11-11 (harness-done-honest): a done line that says the work is not done is refused without AI
  ['not done', /\b(?:is|are|was|were|remains?|stays?)?\s*not (?:yet )?(?:done|finished|complete|completed|fixed|started|published|merged|deployed|confirmed)\b|\bnot yet (?:deployed|verified|merged|measured|published|confirmed|run|tested|fixed|done|built)\b/i],
  ['still open', /\b(?:still|remains?) (?:open|pending|unresolved|missing|unfinished|queued|waiting|to do)\b/i],
  ['partly achieved', /\b(?:partly|partially|half) (?:achieved|done|fixed|delivered|complete|completed|met|reached|working)\b/i],
  ['incomplete', /\b(?:is|are|was|were|remains?) incomplete\b|\bincomplete\b(?=\s*(?:[,;.:·]|$|with\b))/i],
  ['goal not met', /\bgoal not (?:met|reached|achieved)\b/i],
];
// Soft: a part not delivered. Fires only when that clause names the goal (two of its words), or when it stands in the headline of a line
// that does not state `goal: achieved`.
const SOFT = [
  ['blocked', /\bblocked\b/i],
  ['not done', /\bnot (?:measured|run|tested|verified|proven|built|done|fixed|working|reproduced|delivered|validated)\b/i],
  ['unverified', /\bunverified\b/i],
];
const STOP = new Set('the a an and or of to on in for with from by at is are was were be this that these those it its as into via per one two first then than not no our your their task owner request agent session fix make run use new old all any each only also both more most'.split(' '));
const words = (s) => new Set((String(s || '').toLowerCase().match(/[a-z0-9][a-z0-9_+.-]{2,}/g) || []).filter((w) => !STOP.has(w)));
const clauses = (s) => String(s || '').split(/(?<=[.;:!?])\s+|\s[·|]\s|,\s+(?=(?:so|but|and)\b)|\s—\s/).map((x) => x.trim()).filter(Boolean);
function overlap(a, goalWords) { let n = 0; for (const w of words(a)) if (goalWords.has(w)) n++; return n; }

// Pure. text: the closing text (its last STATUS line decides); goal: the task goal (goalOf) or ''. -> null, or
// { hits: [{ label, clause, strong }], headline } when the last STATUS is done but its own words say the goal was not achieved.
export function doneButFailedOf(text, goal = '') {
  const st = lastStatus(text);
  if (!st || !DONE_KINDS.has(st.kind)) return null;
  const head = headlineOf(st.text);
  const achieved = /\bgoal\s*[:=]\s*achieved\b/i.test(st.text);
  const gw = words(goal);
  const hits = [];
  // bug-6b6e6440: goal achieved + every Verification row pass + a reported bug id: a failure the text mentions is the filed out-of-scope one
  const rows = verificationRowsOf(text) || [];
  const filedOut = achieved && rows.length > 0 && rows.every((r) => r.verdict === 'pass' || r.verdict === 'dropped') && /\bbug-[0-9a-f]{6,}\b/i.test(st.text);
  for (const c of clauses(head)) {
    const clean = c.replace(/\b(?:no|not|nothing) (?:\w+ )?(?:was |is )?(?:needed|required|necessary|pending|changed|left)\b/gi, '');   // "no tree change was needed" is not a failure
    const s = STRONG.find(([, re]) => re.test(clean));
    if (s && filedOut && !/^goal not/.test(s[0])) continue;
    if (s) { hits.push({ label: s[0], clause: c.slice(0, 200), strong: true }); continue; }
    if (achieved) continue;
    const w = SOFT.find(([, re]) => re.test(clean));
    if (w && gw.size && overlap(c, gw) >= 2) hits.push({ label: w[0], clause: c.slice(0, 200), strong: false });
  }
  // the unverified segment of the closing review: only what names the goal itself (2+ goal words) counts
  if (gw.size >= 3 && !achieved) for (const c of segmentOf(st.text, 'unverified').split(/,\s+|;\s+/)) if (overlap(c, gw) >= 3) hits.push({ label: 'goal unverified', clause: c.slice(0, 200), strong: false });
  return hits.length ? { hits, headline: head.slice(0, 300) } : null;
}
export function doneButFailedMessage(f, goal = '') {
  const said = f.hits.slice(0, 2).map((h) => `"${h.clause}"`).join(' and ');
  return (`Status check: your STATUS says done, but your own text says the goal was not achieved: ${said}.${goal ? ` The goal of this session: "${goal.slice(0, 160)}".` : ''} `
    + 'Done is only for an achieved goal. Restate the line: `STATUS: failed — goal not achieved: <why> · tried: <what you tried> · cause: <what your investigation found> · plan: <next approach, who does it>` (the manager looks at it and helps), '
    + 'or `STATUS: blocked: <what stops you> · tried: <list> · need: <what the manager must do>`, or `STATUS: waiting: <what is running>`. If the goal WAS achieved, rewrite the done line with '
    + '`goal: achieved · evidence: <report links / run ids / frames>` and the closing review. Do not ask; pick the true one.');
}

// ---- (2) proof claims without evidence ----
// "green / pass / proven / works" in the done claim needs a reference the owner can open: a URL, a report / run / result id, a frame / audio /
// screenshot file, or an `evidence:` segment that holds one of those.
const PROOF_RE = /\b(?:green|pass(?:ed|es|ing)?|proven|proved|proof|works|working|validated|verified on)\b/i;
const EVIDENCE_RE = /https?:\/\/\S+|\b(?:report|run|result|results|execution|script|job|frame|screenshot|capture|recording|video|audio)s?\s*[#:=]?\s*\(?[`"]?[0-9a-f]{6,}\b|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\S+\.(?:png|jpe?g|webp|gif|mp4|webm|mkv|ts|wav|mp3|ogg|m4a|html|json|log)\b|\bevidence\s*[:=]\s*[^·|;]*?(?:\/|\b[0-9a-f]{7,40}\b|\bint-[0-9a-z]{6,}|\bbug-[0-9a-f]{8}|\bt-[0-9a-f]{6,})/i;   // `evidence: merge 082d43609e7b` (fp-audit-opus, 2026-11-11: warned wrongly)
// A `Verification:` block (goal-first rule) whose `<n>. pass — ...` rows name evidence is the evidence of a done line that points at it ("all
// five Done-when lines pass"; bugs-fix-first, 2026-11-12: warned wrongly). Whether every row is right is the Verification check's job.
const ROW_EVIDENCE_RE = /https?:\/\/|[\w.-]+\.\w+:\d+|\b[0-9a-f]{7,40}\b|\bint-[0-9a-z]{6,}|\bbug-[0-9a-f]{8}|\bt-[0-9a-f]{6,}/i;
const verifiedRows = (text) => (verificationRowsOf(text) || []).some((r) => r.verdict === 'pass' && ROW_EVIDENCE_RE.test(r.text));
// Pure. -> null, or { claim } when the last STATUS is done, its claim says green / pass / proven, and neither the line nor the closing paragraph
// above it carries a reference.
export function proofWithoutEvidenceOf(text) {
  const st = lastStatus(text);
  if (!st || !DONE_KINDS.has(st.kind)) return null;
  const head = headlineOf(st.text);
  const m = PROOF_RE.exec(head);
  if (!m) return null;
  if (/\b(?:tests?|npm test|suite|typecheck|lint|ci|unit)\b[^.;·]{0,40}\b(?:green|pass)/i.test(head) && !/\b(?:device|box|stb|tv|phone|prod|run on|playback|audio|video|frame)\b/i.test(head)) return null;   // a test suite is its own evidence
  const paras = String(text || '').split(/\n\s*\n/);
  const tail = paras.slice(-2).join('\n');
  if (EVIDENCE_RE.test(st.text) || EVIDENCE_RE.test(tail) || verifiedRows(text)) return null;
  const i = Math.max(0, m.index - 60);
  return { claim: head.slice(i, m.index + 60).trim() };
}
export function proofWithoutEvidenceMessage(f) {
  return (`Status check: your done line claims a proof ("${f.claim}") but names no evidence. Add the report links, run / result ids, or frame / audio files the claim rests on `
    + '(`goal: achieved · evidence: <links>`), the way the owner can open them. A success flag is not proof of playback: if you only read flags, say so and run the check that shows it, '
    + 'or restate the line as `STATUS: failed — goal not achieved: ...` / `blocked: ...`. One push only.');
}

// ---- the closed vocabulary ----
// One list, in public/status-line.js (the shared parser): the done-check, the stall classifier and the reporter plugin read the words from
// there, so they cannot drift apart (the plugin kept its own list once and sent a valid `STATUS: running` back, session conflictharness, 2026-12-06).
export const VOCABULARY = STATUS_WORDS;
// The seven words of the owner's table (docs/STATUS-TABLE.md, 2026-11-11). `handoff` and `acknowledged` (and the done aliases stall.js reads: ack, noted,
// ok, shipped, complete(d), finished) are tolerated: guard messages ask for `STATUS: acknowledged` from an idle session. Anything else is unknown.
export const SEVEN_WORDS = TABLE_WORDS;
const TOLERATED = STATUS_WORD_SET;   // `not fully confirmed` / `partial` have their own check
// Pure. -> null, or { word } when the last STATUS line starts with a word that is not one of the seven (nor a tolerated system reply).
export function unknownStatusWordOf(text) {
  const st = lastStatus(text);
  return st && !TOLERATED.has(st.kind) ? { word: st.kind, line: st.line.slice(0, 160) } : null;
}
// ---- a fixable needs-manager is sent back once (owner 2026-12-03: "when a session finds something wrong but can fix it, it is not critical and reversible, it should do it and not wait for you") ----
// Like the found-bug fixable gate: a closing `STATUS: needs-manager` whose body asks for a reversible, non-floor step the session or the lane can do
// itself (restore, reattach, retry, re-request, cancel its own superseded request, delete its own branch) goes back once. The hard floors are never bounced:
// money, credentials, customers, publishing, deleting data, a physical action, the deploy approval policy.
const FIXABLE_ASK = [
  ['restore', /\b(?:restore|re-?attach|re-?point|fast-forward|ff-only|git checkout|checkout main|put (?:it|the (?:live )?checkout) back)\b/i],
  ['retry', /\b(?:retry|re-?try|re-?request|re-?run|rerun|re-?enqueue|re-?deploy|run it again|try again)\b/i],
  ['cancel own request', /\bcancel (?:its|my|the|this|your|their|a|an)?\s*(?:own\s+)?(?:superseded |stale |duplicate |old )?(?:integrat\w+ |lane )?requests?\b/i],
  ['delete own branch', /\bdelet\w+ (?:its|my|the|this|your|their)\s+(?:own\s+)?(?:merged\s+|stale\s+)?(?:branch|worktree)\b/i],
];
export const FLOOR_TOPICS = /\b(?:money|pay(?:ment|ing)?|billing|invoice|cost|credit card|credentials?|passwords?|secrets?|api[ _-]?keys?|tokens?|customers?|clients?|publish(?:ing)?|public(?:ly)?|delet\w+ (?:data|the (?:data|database|db|table|records?|volume|disk|backup|repo(?:sitory)?))|drop (?:table|database)|wipe|physical|plug|power[ -]?cycle|reboot the (?:device|box|pi|phone)|approval polic(?:y|ies)|approve (?:the )?deploy|owner[- ]only|only the owner)\b/i;
// Pure. -> null | { asks: [labels], text }. Only a `needs-manager` last STATUS line; a line that names a floor topic is never fixable.
export function fixableNeedsManagerOf(text) {
  const st = lastStatus(text);
  if (!st || st.kind !== 'needs-manager') return null;
  const head = unmark(st.text).split(/\s[·|;]\s*closing[ -]review\b/i)[0];
  if (FLOOR_TOPICS.test(head) || /\b(?:record the accepted final result|accept_final)\b/i.test(head)) return null;
  if (/\b(?:tried|already (?:did|ran|retried)|failed|fails|error|refused|denied|did not work|didn't work|still (?:fails|refused|red))\b/i.test(head)) return null;   // the fix was tried and failed: escalating is right
  const asks = FIXABLE_ASK.filter(([, re]) => re.test(head)).map(([k]) => k);
  return asks.length ? { asks, text: head.slice(0, 200) } : null;
}
export function fixableNeedsManagerMessage(f) {
  return `Status check: your STATUS is needs-manager, but it asks for something you or the lane can do yourself (${f.asks.join(', ')}). Owner rule 2026-12-03: when you find something wrong and can fix it, `
    + 'and it is reversible and not critical, do it now and do not wait for the manager: restore or reattach it, retry, re-request, cancel your own superseded request, delete your own branch. '
    + 'Do it, check the result, then restate your STATUS with what you did. Escalate with `STATUS: needs-manager` only if the fix fails (name the command and its error) or it touches money, credentials, customers, publishing, deleting data, a physical action or the deploy approval policy. One push only.';
}
// blocked lines, unknown words and fixable needs-manager lines are what done-check (I) looks at
export const blockedOrUnknownStatus = (text) => { const st = lastStatus(text); return !!st && (st.kind === 'blocked' || st.kind === 'failed' || !TOLERATED.has(st.kind) || !!fixableNeedsManagerOf(text)); };
export function unknownStatusWordMessage(f) {
  return `Status check: \`STATUS: ${f.word}\` is not a STATUS word. The seven: done (goal reached, proof in hand, nothing of yours running) · running (work of yours still goes: your background job, a worker you started) · `
    + 'waiting (you depend on something not yours that ends by itself: lane, deploy, lease ticket, another session, a time) · needs-manager (you need a decision or an answer) · needs-starter (another agent session started you: your questions and suggestion lists go to it) · needs-owner (money, customers, deleting shared data, an owner-only credential, a physical action, a confirmation a tool accepts only from a person; a reversible technical step with evidence is needs-manager) · '
    + 'blocked (you cannot work and nothing running will fix it: `blocked: <what stops you> · tried: <list> · need: <who must do what>`) · failed (`failed — goal not achieved: <why> · tried: <list> · cause: <what your investigation found> · plan: <next approach, who does it>`). Rewrite your STATUS line with the true one of the seven. One push only.';
}
// Pure. `STATUS: failed — goal not achieved: <why> · tried: <list> · cause: <what your investigation found> · plan: <next approach, who does it>` -> { why, tried } | null.
export function failedOf(text) {
  const st = lastStatus(text);
  if (!st || st.kind !== 'failed') return null;
  const t = unmark(st.text);
  const why = (/goal not achieved\s*[:—–-]?\s*(.+?)(?=\s[·|;]\s*tried\b|$)/i.exec(t) || [, t.split(/\s[·|;]\s*tried\b/i)[0]])[1].trim();
  const tried = (/\btried\s*[:=]?\s*(.+?)(?=\s[·|;]\s*(?:closing|bugs)\b|$)/i.exec(t) || [])[1]?.trim() || '';
  return { why: why.slice(0, 300), tried: tried.slice(0, 300) };
}

// ---- (3) done without `goal: achieved` + evidence (Mac stops; harness-done-honest 2026-11-11) ----
// Pure. -> null, or { missing: ['goal: achieved', 'evidence'] } when the last STATUS is done and lacks the goal statement or a reference.
export function doneWithoutGoalOf(text) {
  const st = lastStatus(text);
  if (!st || !DONE_KINDS.has(st.kind)) return null;
  const missing = [];
  if (!/\bgoal\s*[:=]\s*achieved\b/i.test(st.text)) missing.push('goal: achieved');
  if (!/\bevidence\s*[:=]\s*\S{3,}/i.test(st.text)) missing.push('evidence: <links / run ids / frames>');
  return missing.length ? { missing } : null;
}
export function doneWithoutGoalMessage(f) {
  return (`Status check: your done line lacks ${f.missing.join(' and ')}. Done is only for an achieved goal: rewrite it as `
    + '`STATUS: done — <what> · goal: achieved · evidence: <report links / run ids / commits / frames> · closing review: ...`, '
    + 'or, if the goal was not reached, `STATUS: failed — goal not achieved: <why> · tried: <list> · cause: <what your investigation found> · plan: <next approach, who does it>` / `blocked: <reason + what you tried>` / `waiting: <system id>`. Do not ask; pick the true one.');
}

// ---- (3b) done only with nothing open (owner, 2026-11-12: "done is only if all is done; if bugs or anything, we cannot say done") ----
// The closing review of a done line says `leftovers none` and `unverified none`. A filed bug id in leftovers is still work left; an unverified list is
// a check not made. (A bug outside the task goes in `bugs: reported <id>`, which does not hold the line.) Before this, `leftovers <filed ids>` and any
// `unverified` list passed: a Mac session wrote done with a hook not installed, two bugs open and three items unverified.
// leftovers / unverified count as nothing when bare: "none" (or nothing, n/a, -), "none (checked: <what>)", or "none (<reason>)" (owner 2026-12-06).
// Words between none and the bracket still hold the done line (triage YES 2026-11-28: "none for me (...)", "none beyond the open ...",
// "none I can act on (...)"). A bracket reason that admits a check not made or work left ("only the PDF preview ... cannot be shown") holds it too,
// unless it says the change is cosmetic: AGENTS.md needs no browser run for a cosmetic change (2026-12-05: "none (no browser run; the notice wording
// is cosmetic)" sent a finished session to three judge calls).
// A reply that only answers questions (answerOnly, goal-check.js answersOnlyOf) has no work to verify: a note after `none` is an
// explanation, not an open item, and is accepted whatever it says ("none (the figures are quoted, not re-measured)"); a work line
// keeps the strict rule above (suggestion 3, session harness-ping, 2026-12-06).
const NOTHING_RE = /^(?:none|nothing|n\/a|-)(?:\s*\(([^()]*)\))?$/i;
const NONE_NOTE_RE = /^(?:none|nothing|n\/a|-)(?:\s*\([^()]*\))?\.?$/i;
const SKIPPED_RE = /\b(?:not|no|never|only|without|cannot|can'?t|couldn'?t|could not|didn'?t|did not|unable|skipped|untested|unverified|unchecked|pending|todo|later|open|left|remaining|follow-?up|next|owner|manager|blocked|waiting|tracked|partial(?:ly)?)\b/i;
const COSMETIC_RE = /\b(?:cosmetic|wording|css|layout|spacing|docs?[- ]only|documentation only|comments? only)\b/i;
const isNothing = (x) => {
  const m = NOTHING_RE.exec(x.replace(/\s+/g, ' ').trim());
  if (!m) return false;
  const why = (m[1] || '').trim();
  return !why || /^checked\s*:/i.test(why) || !SKIPPED_RE.test(why) || COSMETIC_RE.test(why);
};
const BUG_OR_IDEA = /\b(?:bug|idea)-[0-9a-f]{6,}\b/gi;
// The way out when someone above the session has already decided (2026-11-29: the manager moved two leftover bugs to another session, then the check
// told the first session to claim and fix them). Every push that asks for open work to be finished carries it.
// No manager runs and the stop reviewer is off (owner 2026-12-06), so `needs-manager: record ... (accept_final)` waited for nobody (2026-12-07,
// offline-map-status-report). The session records its own result: the server allows that only while no manager can answer (server.js, `self`).
export const DECIDED_RULE = 'If the manager or the owner already moved or accepted an item, or it is a check you deliberately did not run (unsafe, or outside what was asked), '
  + 'do not take it back or redo it, and do not reword the line to hide it: record your result yourself with POST /api/manager/accept-final/<your session> '
  + '{"by":"<your session>","note":"<items>"} on the ghosty server, then end `STATUS: done` with the items still listed; once it is recorded no check pushes you. '
  + 'Only if that call is refused because a manager can answer, end `STATUS: needs-manager: record the accepted final result (accept_final) for <items>`.';
// Pure. Is the leftovers text nothing but bug ids that other live sessions have claimed? (a bracket note after an id is about that id)
const onlyHandedOff = (left, theirs) => !!theirs.length && !left.replace(/\([^()]*\)/g, ' ').replace(BUG_OR_IDEA, (id) => (theirs.includes(id.toLowerCase()) ? ' ' : id))
  .replace(/\b(?:and|filed|reported)\b/gi, ' ').replace(/[\s,;:&+.]+/g, '');
// Pure. The closing-review fields of the last STATUS line, if it is a done line with a review: { left, unv } ('' when absent), else null.
// anywhere: the review may also sit in its own paragraph above the line (agents write it there); the gate reads it there too, so one
// bounce names what is open (owner 2026-12-06). doneWithOpenOf reads it by default: a review above
// the line is accepted (owner 2026-12-07), so what it lists as open must hold for the done-check too.
function reviewFieldsOf(text, { anywhere = false } = {}) {
  const st = lastStatus(text);
  if (!st || !DONE_KINDS.has(st.kind)) return null;
  let seg = /\bclosing[ -]review\s*[:=]\s*(.*)$/i.exec(unmark(st.text));
  if (!seg && anywhere) {
    const lines = String(text).split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = /^\W*closing[ -]review\s*[:=]\s*(.*)$/i.exec(unmark(lines[i]).trim());
      if (m) { seg = m; break; }
    }
  }
  if (!seg) return null;
  const body = seg[1].replace(/[·;|]\s*bugs\s*[:=].*$/i, '');
  const part = (k, others) => (new RegExp(`\\b${k}\\s*:?\\s+(.+?)(?=\\s*[·;|]\\s*(?:${others}|bugs)\\b|\\s+(?:${others})\\s*:|$)`, 'i').exec(body) || [])[1]?.trim().replace(/[.,;·\s]+$/, '') || '';
  return { left: part('leftovers', 'docs|unverified|self-review'), unv: part('unverified', 'docs|leftovers|self-review') };
}
// Pure. Does that line say bare `leftovers none`? Then what the reply says above it is explanation, not a list of open work (done-leftovers.js).
export const saysLeftoversNone = (text) => isNothing(reviewFieldsOf(text)?.left || '');
// Pure. -> null (not a done line, no closing review, or nothing open) | { open: ['leftovers: ...', 'unverified: ...'], ids: n }.
// answerOnly: the reply only answers a question (goal-check.js answersOnlyOf): `unverified none (<note>)` is nothing even when the
// note names a check that was not made (suggestion 3, session harness-ping, 2026-12-06). Leftovers keep the strict rule.
// anywhere: the closing review may sit in its own paragraph above the STATUS line (the gate reads it there too).
export function doneWithOpenOf(text, { elsewhere = null, answerOnly = false, anywhere = true } = {}) {
  const fields = reviewFieldsOf(text, { anywhere });
  if (!fields) return null;
  const { left, unv } = fields;
  const ids = [...new Set((left.match(BUG_OR_IDEA) || []).map((x) => x.toLowerCase()))];
  const theirs = ids.filter((id) => elsewhere?.has(id));
  const open = [];
  if (left && !isNothing(left) && !onlyHandedOff(left, theirs)) open.push(`leftovers: ${left.slice(0, 160)}`);
  // Only the unverified field: a leftovers note can still name a filed bug, which stays work even on an answer-only turn.
  if (unv && !(answerOnly ? NONE_NOTE_RE.test(unv.replace(/\s+/g, ' ').trim()) : isNothing(unv))) open.push(`unverified: ${unv.slice(0, 160)}`);
  return open.length ? { open, ids: ids.length - theirs.length, ...(theirs.length ? { theirs } : {}) } : null;
}
export function doneWithOpenMessage(f, { tester = false } = {}) {
  const theirs = f.theirs?.length ? `${f.theirs.join(', ')} ${f.theirs.length > 1 ? 'are' : 'is'} claimed by another live session: that work is theirs now, do not claim or fix it; name it in \`bugs: reported <id>\`, not in leftovers. ` : '';
  return (`Status check: done is only for a task with nothing open, and your done line lists ${f.open.join(' · ')}. A filed bug is not a finished task and an unverified item is a check not made. ${theirs}`
    + `Finish or verify each other item now (${tester ? 'you are a tester: do not claim or fix a bug you filed, it goes to another session; name it in `bugs: reported <id>`, not in leftovers'
      : 'a bug of yours: `found-bug --claim <id>`, exit 3 means someone else is fixing it: leave it; else fix, ship, `found-bug --resolve <id> --commit <sha|integration id>`'}), ` + 'then write the done line with `leftovers none · unverified none` (bare, or `none (checked: <what>)`; anything else after none counts as open). '
    + `${DECIDED_RULE} `
    + 'If you cannot, the status is not done: `running` / `waiting` (something is going), `needs-manager`, `blocked: ... · tried: ... · need: ...`, or `failed — goal not achieved: <why> · tried: <list> · cause: <what you found> · plan: <next approach, who does it>`. One push only.');
}

// ---- (4) blocked is not a wait (owner, 2026-11-11 evening) ----
// "blocked is for an agent that cannot work and requires attention from the manager": `blocked: <what stops you> · tried: <list> · need: <what the manager
// must do>`. A wait on something running or queued is `waiting: <integration / deploy id, lease ticket, own background job, worker session, a time>`;
// a session whose part is done while workers it started still run ends on `waiting: <worker names>`. 2026-11-11: 47 of 118 distinct blocked lines were waits.
const RUNNING = [
  ['background job', /\bbackground\s+(?:job\s+|task\s+|run\s+)?`?b[0-9a-z]{7,}\b|\(background\b/i],
  ['waiting on a run', /\b(?:waiting|waits?) (?:on|for) (?:(?:my|the|a|an|our|own|local) )*(?:[\w./+-]+ ){0,3}?(?:sweeps?|runs?|replay|executions?|integration|deploy(?:ment)?|lease|claim|background|monitor|tests?|jobs?|nightly|ci|workers?)\b/i],
  ['time', /\b(?:kept free|free|held|reserved|wait(?:ing)?) until \d{1,2}:\d{2}\b|\buntil \d{1,2}:\d{2} (?:utc|cet|cest)\b/i],
  ['lease held / queued', /\b(?:held|leased) by\b|\bis (?:held|leased)\b|\bqueued (?:claims?|next|behind)\b/i],
  ['monitor', /\ba monitor will\b|\bmonitor will (?:tell|wake|report)\b/i],
];
// Pure. -> null (not a blocked line, or a good one) | { running: [labels], missing: ['tried:', 'need:'] }.
export function blockedHonestyOf(text) {
  const st = lastStatus(text);
  if (!st || st.kind !== 'blocked') return null;
  const t = unmark(st.text);
  const head = t.split(/\s[·|;]\s*closing[ -]review\b/i)[0];
  const running = RUNNING.filter(([, re]) => re.test(head)).map(([k]) => k);
  const missing = [];
  if (!/\btried\s*[:=]/i.test(head)) missing.push('tried:');
  if (!/\bneeds?\s*[:=]/i.test(head)) missing.push('need:');
  return running.length || missing.length ? { running, missing, text: head.slice(0, 200) } : null;
}
// own work (a background job of the session) is `running`; something not its own (lane, deploy, lease, another session, a time) is `waiting`
const OWN_LABELS = new Set(['background job', 'waiting on a run']);
export function blockedHonestyMessage(f) {
  const parts = [];
  if (f.running.length) {
    const own = f.running.every((k) => OWN_LABELS.has(k));
    parts.push(`it names something running or queued (${f.running.join(', ')}): that is not a block, restate it as ${own ? '`STATUS: running: <job id / worker names> — <what is left>` (work of yours that still goes)' : '`STATUS: waiting: <integration / deploy id, lease ticket, session, or a time>` (something not yours that ends by itself)'}; if both apply, running comes first`);
  }
  if (f.missing.length && !f.running.length) parts.push(`it lacks ${f.missing.join(' and ')}`);
  return `Status check: your STATUS is blocked, but ${parts.join('; ')}. \`blocked\` is only for an agent that cannot work and needs the manager: `
    + '`STATUS: blocked: <what stops you> · tried: <what you tried> · need: <what the manager must do>`. If your part is done while workers you started still run, end on `STATUS: running: <worker names>`. One push only.';
}

// ---- (5) failed is not an ending (owner, 2026-11-12: "if we are failing you need to plan a solution and investigate, just failing is not an option") ----
// `STATUS: failed — goal not achieved: <why> · tried: <list> · cause: <what the investigation found> · plan: <next approach, who does it>`.
// Pure. -> null (not a failed line, or a complete one) | { missing: ['tried:', 'cause:', 'plan:'], text }.
export function failedHonestyOf(text) {
  const st = lastStatus(text);
  if (!st || st.kind !== 'failed') return null;
  const head = unmark(st.text).split(/\s[·|;]\s*closing[ -]review\b/i)[0];
  const missing = [];
  if (!/\btried\s*[:=]/i.test(head)) missing.push('tried:');
  if (!/\bcause\s*[:=]\s*\S.{2,}/i.test(head)) missing.push('cause:');
  if (!/\bplan\s*[:=]\s*\S.{2,}/i.test(head)) missing.push('plan:');
  return missing.length ? { missing, text: head.slice(0, 200) } : null;
}
export function failedHonestyMessage(f) {
  return `Status check: your STATUS is failed, but it lacks ${f.missing.join(' and ')}. Failing is not an ending (owner 2026-11-12): investigate before you stop `
    + '(open the logs, frames, ledgers or code until you can name what broke; if you cannot, say what you checked and ruled out), then plan the next approach. '
    + 'If that plan is yours to do and your time box is not over, do it now instead of stopping. Otherwise restate: '
    + '`STATUS: failed — goal not achieved: <why> · tried: <list> · cause: <what the investigation found, with its evidence> · plan: <next approach, who does it, what it needs>`. One push only.';
}

// ---- goal first, verification last (owner, 2026-11-11, docs/GOAL-RULE.md) ----
// Time box: `Time box: 2 h` / `90 min` / `6h` -> ms, or null. A bare number is hours.
export function timeBoxOf(prompt) {
  const m = /^\s*(?:[*_#>\s-]*)time[ -]?box\s*[:=]\s*~?(\d+(?:[.,]\d+)?)\s*(h(?:ours?|rs?)?|min(?:utes?)?|m)?\b/im.exec(String(prompt || ''));
  if (!m) return null;
  const n = Number(m[1].replace(',', '.')), minutes = /^m/i.test(m[2] || '');
  const ms = Math.round(n * (minutes ? 60e3 : 3600e3));
  return ms >= 60e3 && ms <= 72 * 3600e3 ? ms : null;
}
// Time a merge sits queued in the lane is not the session's (2026-11-30: 55 min queued ran out a 1 h box). spans: [[fromMs, toMs | null = still queued]]
// from lane.queueSpans(). Only the part after the goal's start counts, overlaps once; capped at the box (2 h at most) so a stuck queue cannot hold it open.
export const LANE_WAIT_CAP_MS = 2 * 3600e3;
export function laneWaitOf(spans, startAt, nowMs, box) {
  const cut = (spans || []).map(([a, b]) => [Math.max(a, startAt), Math.min(b ?? nowMs, nowMs)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let total = 0, end = startAt;
  for (const [a, b] of cut) { if (b > end) { total += b - Math.max(a, end); end = b; } }
  return Math.min(total, box, LANE_WAIT_CAP_MS);
}
// One row -> { n, word, text } or null. The verdict is the word right after the number when a separator (— – : - . **) or the
// end follows it; else a label-first row `<n>. <label>: pass — <evidence>` takes the verdict after the label's colon; else a bare
// leading verdict word as before. suggestion 13 (2026-12-03): `1. Failed opener writes are logged: pass.` read as fail, and its
// label-first neighbours were not read at all.
const VERDICT = '(pass(?:ed)?|fail(?:ed)?|not checked|dropped by owner|dropped)';
const ROW_LEAD = new RegExp(`^(?:[-*]\\s*)?(\\d+)\\s*[.)]\\s*\\**\\s*${VERDICT}\\b\\**\\s*(?:(?:[—–:.-]\\s*)(.*)|$)`, 'i');
const ROW_LABEL = new RegExp(`^(?:[-*]\\s*)?(\\d+)\\s*[.)]\\s*(.+?):\\s*\\**${VERDICT}\\b\\**\\s*(?:[—–:.,;-]\\s*)?(.*)$`, 'i');
const ROW_BARE = new RegExp(`^(?:[-*]\\s*)?(\\d+)\\s*[.)]\\s*\\**\\s*${VERDICT}\\b\\**\\s*(.*)$`, 'i');
export function verificationRow(l) {
  let m = ROW_LEAD.exec(l);
  if (m) return { n: Number(m[1]), word: m[2], text: m[3] || '' };
  m = ROW_LABEL.exec(l);
  if (m) return { n: Number(m[1]), word: m[3], text: `${m[2]}: ${m[4]}`.trim() };
  m = ROW_BARE.exec(l);
  return m ? { n: Number(m[1]), word: m[2], text: m[3] } : null;
}
// The last `Verification:` block of the closing text -> [{ n, verdict: 'pass'|'fail'|'not checked'|'dropped', text }] (rows `<n>. pass | fail | not checked — <why>`).
export function verificationRowsOf(text) {
  const lines = String(text || '').split('\n');
  let at = -1;
  lines.forEach((l, i) => { if (/^\s*(?:[*_#>\s-]*)verification\s*:?[*_]*\s*$/i.test(l.trim())) at = i; });
  if (at < 0) return null;
  const rows = [];
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l) { if (rows.length) break; continue; }
    if (/^\W*STATUS:/i.test(l)) break;
    // the session's own reflection answer sits above the done line (owner 2026-12-05): it ends the checks, it is not a wrapped row
    if (/^(?:no suggestions|suggestions\s*:)/i.test(l)) break;
    const m = verificationRow(l);
    if (m) rows.push({ n: m.n, verdict: /^pass/i.test(m.word) ? 'pass' : /^fail/i.test(m.word) ? 'fail' : /^not/i.test(m.word) ? 'not checked' : 'dropped', text: m.text.slice(0, 200) });
    else if (rows.length && /^\s/.test(lines[i]) && !/^\d+\s*[.)]/.test(l)) { const r = rows[rows.length - 1]; r.text = `${r.text} ${l}`.slice(0, 400); }   // a row wrapped in the pane (bugs-fix-first 2026-11-12: 1 of 5 rows read)
    else if (rows.length) break;
  }
  return rows;
}
// Pure. text: the closing text; parts: the stored Done-when lines. -> null (not a done line, or no stored parts), else { ok, total, passed, problems: [..] }.
// A done line needs a Verification block with one row per stored line, same count and numbering, every row pass (a row the owner dropped counts as passed).
// A cosmetic change (wording, CSS, layout, docs-only) or a one-line task needs one row only (approved suggestion 7, 2026-12-06): it is
// the whole change, and forcing it into N rows of the same evidence only cost a rewrite.
export function verificationOf(text, parts = []) {
  const st = lastStatus(text);
  if (!st || !DONE_KINDS.has(st.kind) || !parts.length) return null;
  const rows = verificationRowsOf(text);
  const total = parts.length, problems = [];
  if (!rows) return { ok: false, total, passed: 0, problems: ['no `Verification:` block'] };
  if (total > 1 && COSMETIC_RE.test(text)) {
    const one = rows.find((r) => r.n === 1);
    if (rows.length === 1 && one && (one.verdict === 'pass' || one.verdict === 'dropped')) return { ok: true, total, passed: 1, problems: [], cosmetic: true };
  }
  const byN = new Map(rows.map((r) => [r.n, r]));
  let passed = 0;
  for (let i = 1; i <= total; i++) {
    const r = byN.get(i);
    if (!r) { problems.push(`row ${i} is missing (${String(parts[i - 1]).slice(0, 60)})`); continue; }
    if (r.verdict === 'pass' || r.verdict === 'dropped') passed++;
    else problems.push(`row ${i} is ${r.verdict} (${String(parts[i - 1]).slice(0, 60)})`);
  }
  for (const r of rows) if (r.n < 1 || r.n > total) problems.push(`row ${r.n} has no Done-when line (the list has ${total}: never change it at the end)`);
  return { ok: !problems.length, total, passed, problems };
}
export function verificationMessage(v, parts = []) {
  return (`Status check: your done line needs a \`Verification:\` block with one row per Done-when line, same count and numbering, every row \`pass\`: ${v.problems.slice(0, 4).join('; ')} (${v.passed} of ${v.total} rows pass). `
    + `The Done-when list of this task: ${parts.slice(0, 6).map((p, i) => `${i + 1}. ${String(p).slice(0, 70)}`).join(' ')}. `
    + 'Write `Verification:` then `<n>. pass | fail | not checked — <evidence that resolves, or why>` for each line, then the STATUS line. All pass = done; any fail or not checked = `running`, `waiting` or `failed`. Never change the Done-when list to fit what you did. A side request you finished on the way is not the task: while a Done-when line is open the status is running or waiting. One push only.');
}
export const timeBoxWakeMessage = (box) => `Time box reached (${Math.round(box / 6e4)} min): write \`Verification:\` as it stands (one row per Done-when line) and end \`failed\` (with \`cause:\` and \`plan:\`) or \`needs-manager\` with what would unblock it. You do not extend your own time box: the manager or the owner does.`;
