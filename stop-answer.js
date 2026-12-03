// Every session stop the manager is woken for ends in a message to that session or a recorded decision (owner 2026-11-12; S7a of the
// daily scorecard counts the stops it left unanswered: 28 of 121 empty wakes on 2026-11-12, and 4 more after the manager adopted the rule).
// A rule in the manager's prompt is not enough, so this is a check: a stop event older than GRACE_MS with no send from the manager to
// that session and no manager-actions.jsonl line naming it after the stop is sent back to the manager once (pending-wakes key per stop).
// Pure: findUnanswered(); the server tick reads the three files and types the result (server.js, stopAnswerTick).

export const GRACE_MS = 10 * 60 * 1000;      // the manager gets this long, a wake and a few turns, before it is reminded
export const MAX_AGE_MS = 6 * 3600 * 1000;   // older stops are history, not a reminder
export const MAX_PER_PUSH = 5;
export const LEAD_MS = 2 * 60 * 1000;
// At most one harness check per 30 min (owner 2026-12-03, manager wake noise: 21 harness_check wakes in 3 h, often 2 to 4 minutes apart). Stops
// found meanwhile wait and ride in the next single message (findUnanswered lists them all again, none is marked done while held).
export const MIN_GAP_MS = 30 * 60 * 1000;
// Pure. lastAt: ms of the last reminder sent (or 0). -> true when a new reminder may be typed now.
export const mayRemind = ({ lastAt = 0, now = Date.now(), gapMs = MIN_GAP_MS } = {}) => !Number.isFinite(lastAt) || lastAt <= 0 || now - lastAt >= gapMs;

import { createHash } from 'node:crypto';
const STOP_KIND = /(^|:)(asks|needs-manager)$/;

// The session a stop event is about, or null when the event is no stop for the manager.
export function stopSession(e) {
  if (!e || typeof e !== 'object' || e.handled) return null;
  const kind = String(e.kind || ''), key = String(e.key || ''), body = String(e.body || '');
  if (STOP_KIND.test(kind) || STOP_KIND.test(key)) {
    const k = key.replace(/:(asks|needs-manager)$/, '');
    return (k && k !== key ? k : String(e.session || '')) || null;
  }
  if (key.endsWith(':manager-item')) { const m = body.match(/^(\S+) asks:/); if (m) return m[1]; }
  return null;
}

const bare = (s) => String(s || '').replace(/^mac:/, '');
const names = (a, b) => { const x = bare(a), y = bare(b); return !!x && !!y && (x === y || x.startsWith(y) || y.startsWith(x)); };

// events: manager-events rows; sends: stalls.jsonl `send` rows ({at, session, by}); actions: manager-actions.jsonl rows.
// -> [{ key, session, at, title }] stops that are older than the grace and still unanswered.
export function findUnanswered({ events = [], sends = [], actions = [], now = Date.now(), graceMs = GRACE_MS, maxAgeMs = MAX_AGE_MS, done = new Set() } = {}) {
  const out = [];
  for (const e of events) {
    const session = stopSession(e);
    const at = Date.parse(e?.at);
    if (!session || !Number.isFinite(at) || now - at < graceMs || now - at > maxAgeMs) continue;
    const key = String(e.key || `${session}:stop`) + '@' + e.at;
    if (done.has(key)) continue;
    const mine = sends.some((s) => s && s.type === 'send' && s.by === 'manager-agent' && Date.parse(s.at) >= at && names(s.session, session));
    // The lead covers a decision written just before the feed line. It never reaches back over an earlier stop of this session: that record answered
    // the earlier one (2026-11-29: three stops made seconds after an answer looked answered and were not reminded for 20 to 60 minutes).
    const again = events.some((p) => { const t = Date.parse(p?.at); return t < at && t >= at - LEAD_MS && stopSession(p) === session && !(p.stopTurn && p.stopTurn === e.stopTurn); });
    const from = again ? at : at - LEAD_MS;
    const recorded = actions.some((a) => a && Date.parse(a.at) >= from && (names(a.session, session) || (a.item && String(a.item).includes(bare(session)))));
    if (!mine && !recorded) out.push({ key, session, at: e.at, title: String(e.title || '').slice(0, 100) });
  }
  return out;
}

// ---- Owner-only asks and repeated questions never reach the manager's harness check (owner 2026-12-03, "manager repeats itself") ----
// 24 h review: 3 wakes for one owner-money question of unified-ccode, 3 harness checks for time-sesison, goals asked the same question twice.
// askKey: the same session asking the same thing (digits and spacing ignored) is the same ask.
export const askKeyOf = (session, e) => `${bare(session)}|${createHash('sha1').update(String(`${e?.title || ''} ${e?.body || ''}`).toLowerCase().replace(/[\d\s\W_]+/g, ' ').trim().slice(0, 300)).digest('hex').slice(0, 12)}`;
const MANAGERS = /manager/i;
const HARNESS_LINE = 'escalated to owner, not the manager\'s';
// -> { owner, repeats, rest } over findUnanswered's list.
//   owner:   the stop is owner-only (the rules escalated it to the owner in stalls.jsonl, or the session has an open owner ask). The harness writes
//            ONE decision line per askKey ({by:'harness', askKey}); a later stop with the same askKey is held silently (no line, no check) until the owner sent to the session.
//   repeats: the session asked the same thing before and the manager answered it (send by a manager session after that stop): the answer is re-sent, no wake.
// sends: stalls.jsonl rows (send / escalated); openAsks: open rows of manager-owner-asks.jsonl.
export function classifyUnanswered({ list = [], events = [], sends = [], actions = [], openAsks = [], now = Date.now() } = {}) {
  const owner = [], repeats = [], rest = [];
  const byKey = new Map(events.filter((e) => stopSession(e)).map((e) => [`${String(e.key || `${stopSession(e)}:stop`)}@${e.at}`, e]));
  for (const u of list) {
    const e = byKey.get(u.key) || {}, at = Date.parse(u.at), ak = askKeyOf(u.session, e);
    const ownerSent = (after) => sends.some((s) => s && s.type === 'send' && s.by === 'owner' && names(s.session, u.session) && Date.parse(s.at) >= after);
    const held = actions.find((a) => a && a.by === 'harness' && a.askKey === ak && Date.parse(a.at) <= now + 60_000 && !ownerSent(Date.parse(a.at)) && /escalated to owner/.test(String(a.decision || '')));
    const escalated = sends.some((s) => s && s.type === 'escalated' && names(s.session, u.session) && s.target !== 'starter' && s.escalatedTo !== 'manager' && s.case !== 'needs_manager'
      && /owner|decision|floor/i.test(`${s.reason || ''} ${s.case || ''}`) && Math.abs(Date.parse(s.at) - at) <= GRACE_MS);
    const openAsk = openAsks.some((a) => a && names(a.session, u.session));
    if (held) { owner.push({ ...u, askKey: ak, held: true }); continue; }
    if (escalated || openAsk) { owner.push({ ...u, askKey: ak, held: false }); continue; }
    const prev = events.filter((p) => p !== e && stopSession(p) === u.session && Date.parse(p.at) < at && askKeyOf(u.session, p) === ak).map((p) => Date.parse(p.at)).sort((a, b) => b - a)[0];
    const ans = prev == null ? null : sends.filter((s) => s && s.type === 'send' && MANAGERS.test(String(s.by || '')) && s.text && names(s.session, u.session) && Date.parse(s.at) >= prev && Date.parse(s.at) < at).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    if (ans) { repeats.push({ ...u, askKey: ak, answer: String(ans.text) }); continue; }
    rest.push({ ...u, askKey: ak });
  }
  return { owner, repeats, rest };
}
export const ownerLine = (u, now = new Date()) => ({ kind: 'decision', session: u.session, decision: `${HARNESS_LINE}: ${u.title || 'owner-only ask'}`.slice(0, 200), by: 'harness', askKey: u.askKey, at: now.toISOString() });
export const repeatLine = (u, now = new Date()) => ({ kind: 'decision', session: u.session, decision: 'repeated question: the manager\'s earlier answer was re-sent by the harness', by: 'harness', askKey: u.askKey, at: now.toISOString() });
export const repeatText = (u) => `This is the same question you asked before. The answer you were given then still stands: ${u.answer}`;

export function reminderText(list) {
  const lines = list.slice(0, MAX_PER_PUSH).map((s) => `- ${s.session} (stopped ${s.at.slice(11, 16)} UTC): ${s.title}`);
  return `Harness check: ${list.length} session stop(s) you were woken for have no message to the session and no line in manager-actions.jsonl:\n${lines.join('\n')}\n`
    + 'Every stop ends in a message to that session (api/send or SendMessage) or a recorded decision line (kind decision, session <name>). Do that now for each, then carry on.';
}

// The session the reminder is typed to: the first configured manager session that is not the failover standby (manager.json
// managerSessions is ['mm-manager', 'manager']: [0] was the MiniMax standby, so 26 reminders on 2026-11-13 never reached the Claude manager).
// While the standby is active (failover state minimax) it is a manager like any other, and isStandby says false for it.
export function reminderTarget(sessions, isStandby = () => false) {
  const list = (sessions || []).filter(Boolean);
  return list.find((n) => !isStandby(n)) || list[0] || null;
}

// ---- Opus before the owner (owner 2026-12-03) ----
// A manager turn that ENDS on a question to the owner (chat or free text, not a ledger filing) with no ask-opus record in manager-asks.jsonl in the
// last 15 minutes is sent back to the manager once: the Opus-before-owner gate only covers manager-ask.js filings, so chat questions skipped it.
export const OPUS_WINDOW_MS = 15 * 60 * 1000;
// Pure. -> the closing question (<= 200 chars) or null. STATUS lines and blank lines are ignored; a Q<n> ledger id in the line means it was filed.
export function closingOwnerQuestion(reply) {
  const lines = String(reply || '').split('\n').map((l) => l.trim()).filter((l) => l && !/^\W*STATUS:/i.test(l));
  const last = lines[lines.length - 1] || '';
  const t = last.replace(/[\s*_`"')\]]+$/, '');
  if (t.length < 15 || !t.endsWith('?') || /\bQ\d+\b/.test(t) || /^\|/.test(t)) return null;
  return t.slice(-200);
}
// asks: manager-asks.jsonl rows ({at, point:'opus', ...}). -> { question } when the reply is an owner question with no ask-opus in the window.
export function ownerQuestionWithoutOpus({ reply, asks = [], now = Date.now(), windowMs = OPUS_WINDOW_MS } = {}) {
  const question = closingOwnerQuestion(reply);
  if (!question) return null;
  const opus = asks.some((a) => a && a.point === 'opus' && now - Date.parse(a.at) <= windowMs && now - Date.parse(a.at) >= -60_000);
  return opus ? null : { question };
}
export function opusFirstText(f) {
  return `Harness check: your last turn ended on a question to the owner ("${f.question}") and manager-asks.jsonl has no ask-opus record in the last 15 minutes. Owner rule 2026-12-03: before any question to the owner, in chat or in the ledger, run `
    + '`~/ghosty-sessions/scripts/ask-opus.js --question \'<question + facts>\'`; only a `floor` or `owner` verdict reaches the owner, an `answer` is yours to act on. '
    + 'And never block on it: ask through scripts/manager-ask.js (the ledger), keep handling events, run cbsession in the background. If the question is a hard floor (money, credentials, customers, publishing, deleting data, a physical action) ask-opus still records the floor verdict: run it, then ask.';
}
