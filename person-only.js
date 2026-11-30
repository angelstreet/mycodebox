// What only a person may answer in a session's pane (owner 2026-11-30, suggestion 1 of T-261130-560255): a permission prompt the agent CLI shows
// (a live numbered menu whose words stall.js PERMISSION_RE reads as one), or a stop that asks a person-only confirm (user_ok, "type X to confirm",
// a human's approval). The starter and manager rules said "never answer these" in words only; /api/send now refuses an answer to them from
// anyone but the owner's dashboard. A note that does not answer (e.g. "I raised it to the owner") still goes through on a confirm stop.
import { PERMISSION_RE } from './stall.js';

const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g;
const LIVE_MENU = /^\s*[❯›>]\s*1[.)]\s+\S/m;   // the cursor on option 1 of a menu the CLI draws, not a "1." in the agent's own text
const TAIL_LINES = 15;                       // an open prompt sits at the bottom of the pane; one scrolled up was answered
// the words owner-stop-triage.js reads as a human confirmation (its regex is global, so not shared)
const CONFIRM_RE = /\b(?:reply|answer|type|send|respond)\s+(?:with\s+)?["'`]?([\w.-]+)["'`]?\s+to\s+confirm\b|\buser_ok\b|\b(?:human|person|owner)(?:'s)?\s+(?:confirm\w*|approval)\b|\bonly (?:from )?(?:a|the) (?:person|human|owner)\b/i;
const AFFIRM = /^\W*(?:y|yes|yep|ok(?:ay)?|sure|go(?: ahead)?|proceed|confirm(?:ed)?|approved?|accept(?:ed)?|do it|\d+)\b|\buser_ok\b|\bconfirm(?:ed)?\b|\bapprov(?:e|ed)\b/i;

// Pure: the pane's text -> 'a permission prompt' when the CLI shows one now, else null
export function permissionPrompt(pane = '') {
  const tail = String(pane || '').replace(ANSI, '').split('\n').filter((l) => l.trim()).slice(-TAIL_LINES).join('\n');
  return LIVE_MENU.test(tail) && PERMISSION_RE.test(tail) ? 'a permission prompt' : null;
}

// Pure: a stop's question and a send -> true when the send would answer a person-only confirm
export function answersConfirm(question, payload = {}) {
  const m = String(question || '').match(CONFIRM_RE);
  if (!m) return false;
  if (payload.key !== undefined) return true;   // a menu key or Enter on that stop
  const keys = String(payload.keys || '');
  return AFFIRM.test(keys) || (!!m[1] && new RegExp(`(?:^|\\W)${m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\W|$)`, 'i').test(keys));
}

export const personOnlyRefusal = (session, what) => `${session} is at ${what}: only the owner answers it, on the dashboard. Do not answer it for them: `
  + `raise it to the owner from your own session (scripts/manager-ask.js --source ${session}, or your own needs-owner line).`;
