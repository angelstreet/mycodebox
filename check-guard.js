// What an automatic check (done check, goal check, own-job and parked wakes) must not type into.
// 1. A live draft: their cached stall.draft lags the pane, so the box is read again right before the send; a failed read counts as a draft.
// 2. A throwaway `zz-` test session: a check typing into one spoils the test run (2026-11-30). GHOSTY_ZZ_CHECKS=1 turns the checks back on
//    (to test the checks themselves, on a temp server). Ordinary sends (the API, the send queue, lane results) are not checks and still arrive.
export const checksSkip = (name, env = process.env) => /^zz-/.test(String(name)) && env.GHOSTY_ZZ_CHECKS !== '1';

// A notice about a throwaway session is never the owner's: not pushed, not queued, not listed (2026-11-30: test sessions sat in the
// summary notification as "needs you"). `session` = what the notice is about (itemSession). GHOSTY_ZZ_NOTIFY=1
// shows them again, to test notifications on a temp server.
export const noticeSkip = (session, env = process.env) => /^zz-/.test(String(session || '')) && env.GHOSTY_ZZ_NOTIFY !== '1';

// A throwaway session never costs the manager anything (2026-11-30: test stops reached its feed, it spent turns answering "nothing to
// answer", and they ran model calls). No feed event (so no wake, no wake annotation, no unanswered-stop reminder) and no model call on its
// stop (Jev, router shadow, triage, owner-stop check). The stall log, the card and the dashboard are unchanged.
// GHOSTY_ZZ_MANAGER=1 turns all of it back on, to test the manager path on a temp server.
export const managerSkip = (session, env = process.env) => /^zz-/.test(String(session || '')) && env.GHOSTY_ZZ_MANAGER !== '1';

// A feed event is dropped only when every session it is about is a throwaway one. A filed bug stays: it is about the code, not the test session.
export function managerSkipEvent(event, env = process.env) {
  if (/:bug$/.test(String(event?.key || ''))) return false;
  const sessions = eventSessions(event);
  return sessions.length > 0 && sessions.every((s) => managerSkip(s, env));
}

// Keys that name the check first and the session after it ("done-but-failed:<session>", "unowned:<session>:<tag>"); every other key is "<session>:<kind>".
// unowned: a throwaway zz- session that agents open with raw tmux for a UI repro or a probe is not the manager's (suggestion 2, 2026-12-03).
const CHECK_FIRST = /^(?:(?:suggestions?|goal-check|done-check|worker-auto-close[d]?)(?:-[\w-]+)?|done-but-failed|time-box|proof-risk|reflection-relay|job:unseen|health:session-closed|unowned)$/;

// The session(s) a manager event is about. Unknown words are harmless: a name with no known project stays visible.
export function eventSessions(event) {
  if (typeof event?.session === 'string' && event.session) return [event.session];
  const parts = String(event?.key || '').split(':');
  const mac = parts.indexOf('mac');
  if (mac >= 0 && parts[mac + 1]) return [`mac:${parts[mac + 1]}`];
  if (parts.length < 2) return [];
  if (CHECK_FIRST.test(parts[0])) return [parts[1]];
  if (CHECK_FIRST.test(`${parts[0]}:${parts[1]}`) && parts[2]) return [parts[2]];
  return parts[0].split('+');   // "<a>+<b>:overlap"
}

// The session a feed item / alert is about: its own field, the ask its tag names, the ?s= of its link, else the alert key.
export function itemSession(item, { askSession = () => null } = {}) {
  if (typeof item?.session === 'string' && item.session) return item.session;
  const ask = /^ask-(Q\d+)$/.exec(String(item?.tag || ''));
  if (ask) return askSession(ask[1]) || null;
  const q = /[?&]s=([^&#]+)/.exec(String(item?.url || ''));
  if (q) { try { return decodeURIComponent(q[1]); } catch { return q[1]; } }
  return item?.key ? eventSessions({ key: item.key })[0] || null : null;
}

export async function heldByDraft(hasDraft, name) {
  try { return !!(await hasDraft(name)); } catch { return true; }
}
