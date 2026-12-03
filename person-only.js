// What only a person may answer in a session's pane (owner 2026-11-30, suggestion 1 of T-261130-560255): a permission prompt the agent CLI shows
// (a live numbered menu whose words stall.js PERMISSION_RE reads as one), or a stop that asks a person-only confirm (user_ok, "type X to confirm",
// a human's approval). The starter and manager rules said "never answer these" in words only; /api/send now refuses an answer to them from
// anyone but the owner's dashboard. A note that does not answer (e.g. "I raised it to the owner") still goes through on a confirm stop.
import { PERMISSION_RE } from './stall.js';

const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g;
// the cursor on ANY option of a menu the CLI draws, not a "1." in the agent's own text: a moved cursor left the prompt open to every send (tester-3eb945285b)
const LIVE_MENU = /^\s*[❯›>]\s*\d{1,2}[.)]\s+\S/m;
// Claude Code's plan approval is a permission prompt in other words ("Would you like to proceed? ❯ 1. Yes, and bypass permissions"; tester-78a9de40a6)
const PLAN_RE = /Would you like to proceed\?|Yes, and (?:bypass permissions|auto-accept edits|manually approve edits)|No, keep planning/i;
const ANSWER_MAX = 80;                       // a later line this short that opens with an approval is an answer; a long note that only mentions one is not
const TAIL_LINES = 15;                       // an open prompt sits at the bottom of the pane; one scrolled up was answered
// the words owner-stop-triage.js reads as a human confirmation (its regex is global, so not shared)
const CONFIRM_RE = /\b(?:reply|answer|type|send|respond)\s+(?:with\s+)?["'`]?([\w.-]+)["'`]?\s+to\s+confirm\b|\buser_ok\b|\b(?:human|person|owner)(?:'s)?\s+(?:confirm\w*|approval)\b|\bonly (?:from )?(?:a|the) (?:person|human|owner)\b/i;
const CONFIRM_WORD = /\b(?:reply|answer|type|send|respond)\s+(?:with\s+)?["'`]?([\w.-]+)["'`]?\s+to\s+confirm\b/i;   // its own match: user_ok earlier in the line would hide it
const AFFIRM = /^\W*(?:y|yes|yep|ok(?:ay)?|sure|go(?: ahead)?|proceed|confirm(?:ed)?|approved?|accept(?:ed)?|do it|\d+)\b|\buser_ok\b/i;   // a reply that opens with an approval; "I raised your confirm to the owner" is a note

// Pure: the pane's text -> 'a permission prompt' when the CLI shows one now, else null
export function permissionPrompt(pane = '') {
  const tail = String(pane || '').replace(ANSI, '').split('\n').filter((l) => l.trim()).slice(-TAIL_LINES).join('\n');
  return LIVE_MENU.test(tail) && (PERMISSION_RE.test(tail) || PLAN_RE.test(tail)) ? 'a permission prompt' : null;
}

// Pure: a stop's question (whatever the session's state: a text stop reads 'done') and a send -> true when the send would answer a person-only confirm.
// A long note still goes through when it does not open with an approval and does not contain the confirm word: padding past 80 characters used to hide both.
export function answersConfirm(question, payload = {}) {
  const q = String(question || '');
  if (!CONFIRM_RE.test(q)) return false;
  const word = q.match(CONFIRM_WORD)?.[1];
  if (payload.key !== undefined) return true;   // a menu key, an arrow or Enter on that stop
  const keys = String(payload.keys ?? '').trim();
  if (!keys) return payload.enter !== false;   // an empty send presses Enter, which submits the stop
  if (word && new RegExp(`(?:^|\\W)${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\W|$)`, 'i').test(keys)) return true;
  if (AFFIRM.test(keys)) return true;          // the message opens with an approval, however long the rest is
  return keys.split('\n').some((l) => { const t = l.trim(); return t.length > 0 && t.length <= ANSWER_MAX && AFFIRM.test(t); });
}

export const personOnlyRefusal = (session, what) => `${session} is at ${what}: only the owner answers it, on the dashboard. Do not answer it for them: `
  + `raise it to the owner from your own session (scripts/manager-ask.js --source ${session}, or your own needs-owner line).`;
