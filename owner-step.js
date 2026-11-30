// Is the current stop of a manager-started session a step only the owner can do (owner 2026-11-30: "if it needs me should see
// needs-owner and need you")? Then its card reads "needs you" and it is in the needs-you list; "needs manager" means the manager has
// something left to do (status.ownerStep: public/state.js displayState, public/ask-model.js isOwnersTurn). The session still
// answers to the manager, and nothing here files a question or sends a push.
//   'ask'  = the list already holds it as the filed question, which names the session (no second row);
//   'line' = nothing filed, the session itself is the list row.
//   1. an owner question the manager filed for this session covers the stop (filed after it began, or the stop names it;
//      no start time after a server restart: see below):
//      open -> the owner's step; all of them closed -> the manager's again (it acts on the answer);
//   2. none yet: a `needs-owner` line that only a person can do (their own account sign-in or device, a physical action).
// A technical stop, and a `needs-manager` stop with no question filed for it, stay the manager's.
import { readFileSync, statSync } from 'node:fs';
import { parseLedgerText, showableAsks } from './owner-asks.js';

// Narrow on purpose: a miss leaves the card as before, a false hit would hide the manager's own work.
const OWN = "(?:your|(?:the )?owner'?s)(?: own| personal)?";
const DEVICE = '(?:mac(?:book)?|pc|computer|windows pc|iphone|ipad|phone)';
const PERSON_ONLY = [
  new RegExp(`\\b(?:free|personal|${OWN}) Apple ID\\b|\\bApple ID (?:sign[- ]?in|log[- ]?in|password)\\b`, 'i'),
  new RegExp(`\\b(?:sign|log)(?:s|ing|ged)?[- ]?(?:in|on)\\b[^.;?]{0,40}\\b${OWN} (?:[\\w-]+ )?(?:account|password|log[- ]?in)\\b`, 'i'),
  new RegExp(`\\b(?:install|open|download|approve|accept|click|tap|unlock)\\b[^.;?]{0,60}\\bon ${OWN} ${DEVICE}\\b`, 'i'),
  /\b(?:unplug|replug)\b|\b(?:restart|reboot|power[- ]cycle|switch (?:on|off))\b[^.;?]{0,40}\bby hand\b|\b(?:press|hold)\b[^.;?]{0,30}\bpower button\b/i,
  /\b(?:send|give|type|enter|read|tell)\b[^.;?]{0,30}\b(?:sms|one[- ]time|2fa|verification) code\b|\bscan\b[^.;?]{0,30}\bQR\b/i,
  // money (hard floor): a price, or paying for an account / plan / licence (2026-11-30: "1 paid Apple Developer account (99 USD/year)" read teal
  // whenever its line did not also name an Apple ID). "$1" is left out: it is a shell argument as often as a price.
  /\b\d+(?:[.,]\d+)?\s?(?:USD|EUR|CHF|GBP|dollars?|euros?)\b|\d\s?[€£]|[€£]\s?\d|\b(?:paid|pay for|purchase|buy|subscription to|subscribe to)\b[^.;?]{0,40}\b(?:account|plan|licen[cs]e|membership|tier|seats?|program(?:me)?)\b/i,
];
export const personOnlyStep = (text) => PERSON_ONLY.some((re) => re.test(String(text || '')));

// The ledger as [{ id, source, at, open }]: one row per question asked for a session. `at` is the latest wording's time.
export function asksBySource(records) {
  const open = new Set(showableAsks(records).map((a) => a.id)), byId = new Map();
  for (const r of records) {
    if (!r?.id || typeof r.question !== 'string') continue;
    const source = r.source || /^manager:(.+)$/.exec(String(r.session || ''))?.[1];
    if (source) byId.set(r.id, { id: r.id, source, at: Date.parse(r.at) });
  }
  return [...byId.values()].map((a) => ({ ...a, open: open.has(a.id) }));
}

// Pure. stall: manager.js stallOf(name); asks: asksBySource().
export function ownerStepOf({ name, stall, asks = [] }) {
  const needsOwner = stall?.status === 'needs-owner';
  if (!needsOwner && stall?.case !== 'needs_manager') return false;
  const line = String(stall.managerAsk || stall.question || '');
  // A stop that was already on screen when the server started has no start time (manager.js stallOf at: null). Then only an OPEN
  // question counts, and only for a stop that is about the owner: needs-owner, or a line that says so.
  const since = Date.parse(stall.at), aboutOwner = needsOwner || /\bowner\b/i.test(line);
  const covers = (a) => new RegExp(`\\b${a.id}\\b`).test(line) || (Number.isNaN(since) ? a.open && aboutOwner : a.at >= since);
  const covering = asks.filter((a) => a.source === name && covers(a));
  if (covering.length) return covering.some((a) => a.open) ? 'ask' : false;
  return needsOwner && personOnlyStep(line) ? 'line' : false;
}

// The server's reader: the ledger is read again only when it changed. Unreadable or missing = no questions.
export function createOwnerStep({ file }) {
  let sig = '', asks = [];
  const read = () => {
    try {
      const st = statSync(file), now = `${st.mtimeMs}:${st.size}`;
      if (now !== sig) { asks = asksBySource(parseLedgerText(readFileSync(file, 'utf8')).records); sig = now; }
    } catch { sig = ''; asks = []; }
    return asks;
  };
  return (name, stall) => ownerStepOf({ name, stall, asks: read() });
}
