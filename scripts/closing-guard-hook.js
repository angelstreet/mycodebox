#!/usr/bin/env node
// Stop hook (settings.json, owner 2026-12-05): the closing block is checked by code at the end of the turn, in the same turn, instead of
// by a done-check message minutes later. The reporter plugin's Stop guard does not run on Team accounts (cc-plugin-sec-default skips
// every classic.* plugin hook, bug-81f093be), so this is a plain settings hook. It blocks the stop ONCE (never when stop_hook_active):
//   - no STATUS line at all;
//   - a closing STATUS (done / failed / blocked / needs-*) without a `Summary:` block of 1 to 10 lines of at most 160 characters;
//     a reply that is only a done STATUS line (a follow-up after the done, owner 2026-12-05) owes none, and neither does an
//     answer-only turn: the goal asks for an answer and the reply cites no commit (suggestion 1, session harness-ping, 2026-12-06);
//   - a done line of a task session (one with a stored goal) without its closing review, with something open in it, or without a
//     `Verification:` row per Done-when line (owner 2026-12-06: the late done-check push landed between the agent's closing prose and
//     its summary card; the gate answers every gap in ONE bounce, in the same turn, where the reader never shows it);
//   - `STATUS: waiting: integration <id>` without `Summary:` and `Verification:` (owner 2026-12-06: the closing turn comes before the lane);
//   - a `waiting:` line on a turn that asks the owner to decide (owner 2026-12-11: only needs-owner reaches the owner as a question).
// Same parsers as the reader and done-check.js (public/status-line.js, public/reader-summary.js, done-check.js, status-honesty.js), so the
// two never disagree.
// Fails open: outside tmux, in a manager session, in a subagent, on any error.
// Installed by scripts/install-guard-hooks.js (also run by cbsession for the account it starts on).
import { execFileSync } from 'node:child_process';
import { readFileSync, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { lastStatus, isBareStatus } from '../public/status-line.js';
import { summaryOf } from '../public/reader-summary.js';
import { bareTurnOf } from '../goal-check.js';
import { closingReviewOf } from '../done-check.js';
import { doneWithOpenOf, doneWithOpenMessage, doneButFailedOf, verificationOf, verificationMessage } from '../status-honesty.js';
import { TESTER_PREFIX } from '../tester-worker.js';
import { checksSkip } from '../check-guard.js';
import { lastPromptOf, prevStatusLineOf } from '../conversation.js';
import { isEntry } from './is-entry.js';
import { openListOf, sessionPagesOpen, openListFinding, openListMessage } from '../open-list.js';
import { switchValue, ruleOnIn, RULE_SWITCHES } from '../public/rule-switches.js';

// Same set as done-check.js SUMMARY_KINDS (test/closing-guard-hook.test.js checks it). done-check.js is imported for its parsers only:
// it is already in this hook's closure (goal-check.js imports it), so the gate and the done-check read the same text the same way.
// A final closing turn only: a needs-* turn that asks or confirms is not sent back for a missing summary (approved suggestion 8, 2026-12-06).
export const SUMMARY_KINDS = new Set(['done', 'failed', 'blocked']);
export const STATUS_REASON = 'Closing check: end the turn with one STATUS line (the STATUS table in AGENTS.md). '
  + 'Resend only your closing text plus that line; do not redo any work.';
// A long Summary is accepted (owner 2026-12-07): a resend re-reads the whole context to fix only the layout.
export const SUMMARY_REASON = 'Closing check: before `Verification:` and the STATUS line, add `Summary:` and 1 to 10 short lines '
  + '(bullet points are fine; under 160 characters each: what happened, what it means, what the owner must do; no ids, paths or commands). '
  + 'Resend only the closing block (Summary, Verification, the same STATUS line); do not redo any work.';

// Owner 2026-12-06: `STATUS: waiting: integration <id>` is the last turn of the task. A clean merge wakes nobody (integration-notify.js
// closedWaitOn), so the closing block is owed here, before the lane runs, not in a ping-pong after it.
export const WAIT_INTEGRATION_REASON = 'Closing check: `STATUS: waiting: integration <id>` is your last turn: a clean merge does not wake you again. '
  + 'Give the full closing block now: `Summary:` (1 to 10 short lines, bullet points are fine), then `Verification:` with one row per Done-when line '
  + '(pass/fail and its evidence), then the same STATUS line. Resend only that closing block; do not redo any work.';
export const isIntegrationWait = (st) => st?.kind === 'waiting' && /\bintegration\s+int-[\w-]+/i.test(st.text || '');

// Owner 2026-12-11: a turn that asks the owner to decide ends needs-owner, the only word the reader shows as a question. Session
// node3-to-dell-infra wrote "Your call: approve or decline the dashboard change" over `STATUS: waiting: approval of <branch>`, and the
// owner never saw it as an ask. A `waiting:` line on a turn whose text asks the owner for a decision is sent back once.
export const OWNER_ASK_RE = /\b(?:your call|approve or decline|(?:can|will|do|could|would) you approve|needs? your (?:approval|decision|tap|ok)|waiting on (?:you|your)|you (?:must|need to|have to) (?:approve|decide|tap))\b/i;
export const WAIT_OWNER_REASON = 'Closing check: this turn asks the owner to decide, but ends `STATUS: waiting:`; the reader shows waiting as no question, '
  + 'so the owner never sees the ask. End it `STATUS: needs-owner: <one-line question> [1 ... / 2 ...]` (an approval held for the owner: '
  + '`STATUS: needs-owner: approve <branch> on the dashboard (Integration)? [1 approve / 2 decline]`). If nothing is asked of the owner, drop '
  + 'the ask from the text and keep waiting. Resend only the closing block; do not redo any work.';
export const isOwnerAskWait = (st, text) => st?.kind === 'waiting' && OWNER_ASK_RE.test(String(text || ''));

// The closing review is owed on the STATUS line itself (AGENTS.md: the line carries `closing review: leftovers none · unverified none`).
// Repo-neutral on purpose: this hook is installed on every Claude config dir of this host (VirtualPyTest keeps a `docs` part too).
export const REVIEW_REASON = 'Closing check: your STATUS: done line carries no closing review. '
  + 'Add `closing review: leftovers none · unverified none` to that same line (both parts; `none (checked: <what>)` is fine, and any other part '
  + 'your own rules ask for stays). Resend only the closing block (Summary, Verification, the same STATUS line); do not redo any work.';

// The done-check's own message, said as the gate's reason: the same words, the gate's prefix, no push wording (the gate blocks once).
const asGate = (msg) => String(msg || '').replace(/^Status check: /, 'Closing check: ').replace(/\s*One push only\.$/, '');

// The stored goal entry of a tmux session (`<state>/goals.json`), read once. The answer-only check needs the goal the session
// was given, which the pane text does not carry (suggestion 1, session harness-ping, 2026-12-06). Unreadable: null, the old path.
export function storedEntryOf(session, read = (f) => readFileSync(f, 'utf8')) {
  if (!session) return null;
  const dir = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
  try { return JSON.parse(read(join(dir, 'goals.json')))?.[session] || null; } catch { return null; }
}

// The owner's switches (manager.json, the rules page; harness unhobbling review 2026-12-09): a check that is off or in dry run, and a
// rule line in rulesOff, no longer blocks the stop either. Before, the switch silenced only the late done-check push while this gate,
// the main enforcement since 2026-12-05, still sent the turn back. Unreadable config: every check on, as before.
const SWITCH = Object.fromEntries(RULE_SWITCHES.map((s) => [s.key, s]));
export function gateSwitches(cfg = {}) {
  const live = (key) => switchValue(SWITCH[key], cfg) === 'live';
  const ruleOn = ruleOnIn(cfg);
  return {
    summary: live('summaryCheck'),
    review: live('doneCheck') && ruleOn('donecheck.closingReview'),
    openItems: live('doneCheck') && ruleOn('donecheck.openItems'),
    verification: live('goalCheck'),
  };
}
export const ALL_ON = Object.freeze({ summary: true, review: true, openItems: true, verification: true });
export function managerConfigOf(read = (f) => readFileSync(f, 'utf8')) {
  const dir = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
  try { return JSON.parse(read(join(dir, 'manager.json'))) || {}; } catch { return {}; }
}

// Owner 2026-12-27: done means every goal is reached. A done line, even a bare one or one that answers a question mid-task, is sent back
// when the reply or a page this session published still lists items as not done (open-list.js). pageLists: sessionPagesOpen's answer.
export function openListGap(text, st, session = null, on = ALL_ON, pageLists = []) {
  if (!on.openItems || st?.kind !== 'done') return null;
  if (String(session || '').startsWith(TESTER_PREFIX) || checksSkip(session)) return null;
  const f = openListFinding(openListOf(text), pageLists || []);
  return f ? asGate(openListMessage(f)) : null;
}

// Pure. -> the block reason, or null to let the turn end. `on`: gateSwitches(manager.json); default every check on.
export function closingGap(text, entry = null, prompt = null, session = null, on = ALL_ON, prevStatus = '', pageLists = []) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const st = lastStatus(text);
  if (!st) return STATUS_REASON;
  if (isOwnerAskWait(st, text)) return WAIT_OWNER_REASON;   // before the bare-turn skip: a short reply to a lane notice asked too
  const open = openListGap(text, st, session, on, pageLists);   // before the bare-turn skip: an answer mid-task is no done either
  if (open) return open;
  // an answer-only turn (judged by this turn's own prompt) or a short reply to a lane / judge notice ends bare (owner 2026-12-06)
  if (bareTurnOf(text, entry, prompt, prevStatus)) return null;
  if (isIntegrationWait(st)) {
    const sm = summaryOf(text);
    if ((on.summary && !sm?.lines.length) || (on.verification && !/^\W*Verification\W*:/im.test(text))) return WAIT_INTEGRATION_REASON;
    return null;
  }
  if (!SUMMARY_KINDS.has(st.kind) || isBareStatus(text)) return null;   // a bare done line answers a follow-up (short closing, owner 2026-12-05)
  const gaps = [];
  const sm = summaryOf(text);
  if (on.summary && !sm?.lines.length) gaps.push(SUMMARY_REASON);
  gaps.push(...closingBlockGaps(text, entry, session, on));
  if (!gaps.length) return null;
  return gaps.length === 1 ? gaps[0] : gaps.join('\n\n');   // one bounce, every gap named: the agent rewrites the block once
}

// The gaps of the closing block that the done-check would push minutes later (owner 2026-12-06: the push landed between the agent's
// closing prose and its summary card, so the owner read a check before the summary; the gate is invisible in the reader, the push is not).
// Same parsers as done-check.js (closingReviewOf, doneWithOpenOf, verificationOf), so the gate and the push never disagree.
// A session without a stored goal owes none of it: it is not a task session, and the done-check stays its backup.
export function closingBlockGaps(text, entry = null, session = null, on = ALL_ON) {
  const gaps = [];
  if (!entry) return gaps;
  if (String(session || '').startsWith(TESTER_PREFIX)) return gaps;   // a tester owes its verdict line, not a closing review
  if (checksSkip(session)) return gaps;                               // a throwaway zz- session owes nothing
  if (doneButFailedOf(text, entry.goal)) return gaps;                // a done line that reports a failure is restated as failed, not reviewed
  const cr = closingReviewOf(text);
  if (on.review && cr?.missing) gaps.push(REVIEW_REASON);
  const od = on.openItems && doneWithOpenOf(text, { anywhere: true });   // the review may sit in its own paragraph: read it there too
  if (od) gaps.push(asGate(doneWithOpenMessage(od)));
  const parts = Array.isArray(entry.parts) ? entry.parts : [];
  if (on.verification && parts.length) {
    const v = verificationOf(text, parts);
    if (v && !v.ok) gaps.push(asGate(verificationMessage(v, parts)));
  }
  return gaps;
}

// Pure. The hook input -> whether to look at all.
export function applies(e, session) {
  if (!e || e.stop_hook_active || e.agent_id) return false;
  if (!session || /^manager(?:$|[-_])/.test(session)) return false;
  return true;
}

// The last assistant text: the field newer engines send, else the last assistant entry of the transcript.
export function lastAssistantText(e) {
  if (typeof e.last_assistant_message === 'string') return e.last_assistant_message;
  try {
    const rows = readFileSync(e.transcript_path, 'utf8').trimEnd().split('\n');
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = JSON.parse(rows[i]);
      if (r.type !== 'assistant') continue;
      const c = r.message?.content;
      const t = typeof c === 'string' ? c : (c || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      if (t.trim()) return t;
    }
  } catch { /* fail open */ }
  return '';
}

// The message that started this turn, from the newest 1 MiB of the transcript. Unreadable: null, the stored goal decides.
export function lastPromptOfHook(e, bytes = 1024 * 1024) { return transcriptFactsOfHook(e, bytes).prompt; }
// The prompt of this turn and the STATUS line of the closing before it, from one read of the newest `bytes`. Unreadable: { null, '' }.
export function transcriptFactsOfHook(e, bytes = 1024 * 1024) {
  let fd = null;
  try {
    fd = openSync(e.transcript_path, 'r');
    const size = fstatSync(fd).size, len = Math.min(size, bytes), buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    let s = buf.toString('utf8');
    if (len < size) s = s.slice(s.indexOf('\n') + 1);   // the first line is cut
    return { prompt: lastPromptOf(s) || null, prevStatus: prevStatusLineOf(s) };
  } catch { return { prompt: null, prevStatus: '' }; } finally { if (fd !== null) try { closeSync(fd); } catch { /* closed */ } }
}

function tmuxSession() {
  if (!process.env.TMUX) return null;
  const pane = process.env.TMUX_PANE;
  try {
    return execFileSync('tmux', pane ? ['display-message', '-p', '-t', pane, '#S'] : ['display-message', '-p', '#S'],
      { encoding: 'utf8', timeout: 2000 }).trim() || null;
  } catch { return null; }
}

if (isEntry(import.meta.url, process.argv[1])) {
  try {
    const e = JSON.parse(readFileSync(0, 'utf8') || '{}');
    const session = tmuxSession();
    if (applies(e, session)) {
      const t = transcriptFactsOfHook(e);
      const text = lastAssistantText(e), on = gateSwitches(managerConfigOf());
      const pages = on.openItems && lastStatus(text)?.kind === 'done'
        ? sessionPagesOpen(process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty'), session) : [];
      const reason = closingGap(text, storedEntryOf(session), t.prompt, session, on, t.prevStatus, pages);
      if (reason) process.stdout.write(JSON.stringify({ decision: 'block', reason }) + '\n');
    }
  } catch { /* fail open */ }
}
