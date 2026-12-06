#!/usr/bin/env node
// Stop hook (settings.json, owner 2026-12-05): the closing block is checked by code at the end of the turn, in the same turn, instead of
// by a done-check message minutes later. The reporter plugin's Stop guard does not run on Team accounts (cc-plugin-sec-default skips
// every classic.* plugin hook, bug-81f093be), so this is a plain settings hook. It blocks the stop ONCE (never when stop_hook_active):
//   - no STATUS line at all;
//   - a closing STATUS (done / failed / blocked / needs-*) without a `Summary:` block of 1 to 10 lines of at most 160 characters;
//     a reply that is only a done STATUS line (a follow-up after the done, owner 2026-12-05) owes none, and neither does an
//     answer-only turn: the goal asks for an answer and the reply cites no commit (suggestion 1, session harness-ping, 2026-12-06);
//   - `STATUS: waiting: integration <id>` without `Summary:` and `Verification:` (owner 2026-12-06: the closing turn comes before the lane).
// Same parsers as the reader and done-check.js (public/status-line.js, public/reader-summary.js), so the two never disagree.
// Fails open: outside tmux, in a manager session, in a subagent, on any error.
// Installed by scripts/install-guard-hooks.js (also run by cbsession for the account it starts on).
import { execFileSync } from 'node:child_process';
import { readFileSync, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { lastStatus, isBareStatus } from '../public/status-line.js';
import { summaryOf, summaryWhy } from '../public/reader-summary.js';
import { bareTurnOf } from '../goal-check.js';
import { lastPromptOf } from '../conversation.js';
import { isEntry } from './is-entry.js';

// Same set as done-check.js SUMMARY_KINDS (test/closing-guard-hook.test.js checks it); not imported: done-check.js pulls in half the server.
// A final closing turn only: a needs-* turn that asks or confirms is not sent back for a missing summary (approved suggestion 8, 2026-12-06).
export const SUMMARY_KINDS = new Set(['done', 'failed', 'blocked']);
export const STATUS_REASON = 'Closing check: end the turn with one STATUS line (the STATUS table in AGENTS.md). '
  + 'Resend only your closing text plus that line; do not redo any work.';
export const SUMMARY_REASON = 'Closing check: before `Verification:` and the STATUS line, add `Summary:` and 1 to 10 short lines '
  + '(bullet points are fine; under 160 characters each: what happened, what it means, what the owner must do; no ids, paths or commands). '
  + 'Resend only the closing block (Summary, Verification, the same STATUS line); do not redo any work.';

// Owner 2026-12-06: `STATUS: waiting: integration <id>` is the last turn of the task. A clean merge wakes nobody (integration-notify.js
// closedWaitOn), so the closing block is owed here, before the lane runs, not in a ping-pong after it.
export const WAIT_INTEGRATION_REASON = 'Closing check: `STATUS: waiting: integration <id>` is your last turn: a clean merge does not wake you again. '
  + 'Give the full closing block now: `Summary:` (1 to 10 short lines, bullet points are fine), then `Verification:` with one row per Done-when line '
  + '(pass/fail and its evidence), then the same STATUS line. Resend only that closing block; do not redo any work.';
export const isIntegrationWait = (st) => st?.kind === 'waiting' && /\bintegration\s+int-[\w-]+/i.test(st.text || '');

// The stored goal entry of a tmux session (`<state>/goals.json`), read once. The answer-only check needs the goal the session
// was given, which the pane text does not carry (suggestion 1, session harness-ping, 2026-12-06). Unreadable: null, the old path.
export function storedEntryOf(session, read = (f) => readFileSync(f, 'utf8')) {
  if (!session) return null;
  const dir = process.env.GHOSTY_STATE_DIR || join(homedir(), '.local', 'state', 'ghosty');
  try { return JSON.parse(read(join(dir, 'goals.json')))?.[session] || null; } catch { return null; }
}

// Pure. -> the block reason, or null to let the turn end.
export function closingGap(text, entry = null, prompt = null) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const st = lastStatus(text);
  if (!st) return STATUS_REASON;
  // an answer-only turn (judged by this turn's own prompt) or a short reply to a lane / judge notice ends bare (owner 2026-12-06)
  if (bareTurnOf(text, entry, prompt)) return null;
  if (isIntegrationWait(st)) {
    const sm = summaryOf(text);
    if (!sm?.lines.length || !/^\W*Verification\W*:/im.test(text)) return WAIT_INTEGRATION_REASON;
    return sm.tooLong ? tooLongReason(sm) : null;
  }
  if (!SUMMARY_KINDS.has(st.kind) || isBareStatus(text)) return null;   // a bare done line answers a follow-up (short closing, owner 2026-12-05)
  const sm = summaryOf(text);
  if (!sm?.lines.length) return SUMMARY_REASON;
  return sm.tooLong ? tooLongReason(sm) : null;
}

// The block is there but too long: say which lines, so the agent shortens them and keeps the block (int-wordy 2026-12-05 rebuilt it after
// "add `Summary:`" and the plain-words check sent it back again).
export function tooLongReason(sm) {
  const what = summaryWhy(sm);
  return `Closing check: your \`Summary:\` block is there but too long: ${what}. Shorten only those lines, keep every label and `
    + 'line on its own row (a line indented under another is joined to it). Bullet points are fine. '
    + 'Resend only the closing block (Summary, Verification, the same STATUS line); do not redo any work.';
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
export function lastPromptOfHook(e, bytes = 1024 * 1024) {
  let fd = null;
  try {
    fd = openSync(e.transcript_path, 'r');
    const size = fstatSync(fd).size, len = Math.min(size, bytes), buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    let s = buf.toString('utf8');
    if (len < size) s = s.slice(s.indexOf('\n') + 1);   // the first line is cut
    return lastPromptOf(s) || null;
  } catch { return null; } finally { if (fd !== null) try { closeSync(fd); } catch { /* closed */ } }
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
      const reason = closingGap(lastAssistantText(e), storedEntryOf(session), lastPromptOfHook(e));
      if (reason) process.stdout.write(JSON.stringify({ decision: 'block', reason }) + '\n');
    }
  } catch { /* fail open */ }
}
