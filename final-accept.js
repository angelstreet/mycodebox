// Accepted final (2026-11-26): the manager accepted a session's partial / failed / blocked result as final, and the harness kept pushing it (time box,
// "blocked lacks tried: and need:") and raising `asks` events. The record is explicit only (`accept_final` on a send, or POST /api/manager/accept-final/:s),
// never guessed from message text, and (owner 2026-12-05) an accepted result reads as passed: the card line says so. The session's own rows, STATUS and goal checks are not rewritten, a failed row stays as the session wrote it. While it stands the harness
// sends the session nothing and raises no ask for it. A later owner / manager task message reopens it. State: <state>/accepted-final.json, journal .jsonl.
import { readFileSync, writeFileSync, renameSync, appendFileSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { doneWithOpenOf } from './status-honesty.js';

// What every manager event for a stopped session carries: a decision only typed to the session records nothing, and the checks push on.
export const acceptHint = (session) => `final? record it: POST /api/manager/accept-final/${session} {"by":"manager-agent"}`;
// Pure. 2026-11-29: the manager accepted a result in words only, and the done check then told the session to take the moved work back. So its text to a
// session stopped on a done line with open items (stop.doneWithOpen: accept it or send it back) must say which. -> '' | why the send is refused.
// `stop` is the last published poll's, `live` the manager's own record: the manager's event for a stop goes out inside the poll that finds it, so a send
// right after the event met a published status that still said working, and was typed (2026-11-30, red after a deploy). Either one refuses.
export function unrecordedAnswerOf({ session, by, payload = {}, stop = null, live = null, accepted = false, suggesting = false } = {}) {
  const open = stop?.doneWithOpen || live?.doneWithOpen;
  if (by !== 'manager-agent' || payload.key !== undefined || typeof payload.accept_final === 'boolean' || accepted || suggesting || !open) return '';
  return `${session} is stopped on a done line with open items (${open.join(' · ').slice(0, 200)}). Say what this message is: "accept_final": true if it accepts the result as final (recorded, no check pushes the session again), or "accept_final": false if the session still has work. Nothing was sent.`;
}
// The card line of an accepted session: its own last STATUS line ("record your acceptance") read as a wait nobody answered (owner, 2026-11-29).
export const acceptedLine = (rec) => (rec?.self ? 'accepted as final by the session itself, the manager being away' : rec?.by === OPUS_APPROVER ? 'accepted as final by Opus, the manager being paused' : `accepted as final by the ${rec?.by === 'manager-agent' ? 'manager' : isTaskActor(rec?.by) || !rec?.by ? 'owner' : `session that started it (${rec.by})`}`) + ' — passed';
// Nothing is typed to the session when its result is accepted (owner 2026-12-06): its done and the done-check reply are the one ping-pong.
// Who may accept, and whose text reopens: the owner (the dashboard sends no `by`), the owner's relayed words, the manager. Harness actors never do.
export const isTaskActor = (by) => by === 'owner' || by === 'manager-agent' || /^owner-/.test(String(by || ''));
// Who may record or reopen the acceptance of one session (owner 2026-12-04): the owner, the manager, or that session's own live starter (manager-owned.js
// starterOf: the agent session that spawned it; with the manager paused its "needs-manager: record the accepted final result" parked forever). Any other
// session is refused. `starter` is the server's starterOf(session), never a caller's input; `by` is the verified sender (sender-verify.js).
// self (owner 2026-12-05, "since manager is paused we should allow"): the session itself, only while no manager can answer (the server decides it,
// server.js managerAvailableNow), so the rules judge's "record final acceptance" is no longer refused with the manager paused.
// approver (owner 2026-12-05, "all must be done either automatically or approved by an opus"): the rules executor's Opus / Fable verdict
// (manager-rules-exec.js), recorded as by "opus-approver", only while no manager can answer (the server decides it) and only through that path.
export const OPUS_APPROVER = 'opus-approver';
export const mayAcceptFinal = (by, { starter = null, self = false, approver = false } = {}) => isTaskActor(by) || (!!starter && !!by && by === starter) || (self && !!by) || (approver && by === OPUS_APPROVER);
// A harness reopen of a task (tester, failed deploy, not live) is new work for its developer: its record goes before the wake is typed, else the stop on
// that work is muted too (2026-11-30: a reopened, accepted session ended needs-manager and no event reached the manager). Null = nothing newly reopened.
export const unmuteOnReopen = (reopen, drop) => (task, o) => {
  const ev = reopen(task, o);
  if (ev && o?.session) drop(o.session, o.cause === 'tester' ? 'tester' : 'harness', `task ${task} reopened (${o.cause})`);
  return ev;
};
// Does the lane's word on this request ask its developer for new work? A reopen is not the only way to give some. No: a main-red return ("nothing to do",
// the lane queues it again itself), a request on its way, and merged_ci_red (the manager decides).
export const laneAsksWork = (r) => (r?.state === 'returned' && r.outcome !== 'main_red') || r?.state === 'deploy_failed' || r?.state === 'returned_after_deploy';
// Pure. Is a `needs-manager:` ask nothing but "record my result as final"? Anchored at the start: an ask for a decision that only mentions it is not one.
const ACCEPT_ASK = /^\W*(?:please\s+)?(?:record\s+(?:the\s+|my\s+)?(?:accepted\s+final\s+result|final\s+acceptance|accept_final)|accept_final)\b/i;
// Pure. Open items handed to a suggestion builder (owner 2026-12-08: interactive-choice-dialogs said done with "unverified: whether a live bot
// uses the block", Opus approved the suggestion that checks exactly that and started a builder, and with no manager the done still fell to the
// owner after 5 min). The source stop's open items become Done-when lines of the builder (at most 5 in all, the goal rule), so they are
// really handed over, and the source's done is accepted with a note naming the builder. -> null when there is nothing open to hand over.
export function handOverOpen({ open = [], fresh, taken = 0 } = {}) {
  const items = (open || []).map((o) => String(o).replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, Math.max(0, 5 - taken));
  if (!items.length || !fresh) return null;
  return { lines: items.map((o) => `${o.slice(0, 300).replace(/:(?=\s)/g, ' -')} (left open by the original session, verify or finish it)`),
    note: `open items handed to ${fresh} with its approved suggestions: ${items.join(' · ')}`.slice(0, 400) };
}
// Pure. The open items of a turn that ended on STATUS: done (the suggestions ledger's context of the listing turn): the triage can start the
// builder before the stop's own classification lands (2026-12-08: triage 08:51:31, stall 08:51:33). -> [] when the turn's last STATUS is not done.
export function openOfDoneTurn(text) {
  const t = String(text || ''), at = t.lastIndexOf('STATUS:');
  if (at < 0 || !/^STATUS:\s*done\b/i.test(t.slice(at))) return [];
  return doneWithOpenOf(t.slice(at))?.open || [];
}
export const isAcceptAsk = (text) => ACCEPT_ASK.test(String(text || ''));
// With no manager able to answer, that ask waits for nobody and the session may record it itself (`self`), so the harness records it: nothing is
// typed and no event is raised (owner 2026-12-07, "all is automatic"). -> true when recorded; false: the ask goes on to the manager as before.
export async function recordAcceptAsk({ session, ask, available, accept }) {
  if (!isAcceptAsk(ask) || await Promise.resolve().then(available).catch(() => true)) return false;
  accept(session, `recorded by the harness: ${ask}`);
  return true;
}
// TUI housekeeping typed into a pane is not a task.
const HOUSEKEEPING = /^\/(?:exit|quit|clear|compact|status|cost|usage|context|model|rename|remote-control)\b/i;
export const isTaskMessage = (by, text) => isTaskActor(by) && !!String(text || '').trim() && !HOUSEKEEPING.test(String(text).trim());

export function createFinalAccept({ stateDir, now = Date.now, log = console } = {}) {
  const file = join(stateDir, 'accepted-final.json');
  const journal = join(stateDir, 'accepted-final.jsonl');
  let cache = { key: '', all: {} };
  function load() {
    try {
      const st = statSync(file), key = `${st.mtimeMs}:${st.size}:${st.ino}`;
      if (key !== cache.key) cache = { key, all: JSON.parse(readFileSync(file, 'utf8')) || {} };
    } catch (e) {
      if (e.code === 'ENOENT') cache = { key: '', all: {} };
      else log.error?.('[final-accept] read', e.message);   // an unreadable file keeps what was last read
    }
    return cache.all;
  }
  function save(all) {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(all));
    renameSync(`${file}.tmp`, file);
    cache = { key: '', all };
  }
  const note = (e) => { try { appendFileSync(journal, JSON.stringify({ at: new Date(now()).toISOString(), ...e }) + '\n'); } catch {} };
  const has = (name) => Object.hasOwn(load(), name);
  return {
    file,
    has,
    get: (name) => (has(name) ? load()[name] : null),
    list: () => ({ ...load() }),
    accept(name, { by, note: why = '', starter = null, self = false, approver = false } = {}) {
      self = !!self && by === name && !isTaskActor(by) && by !== starter;
      if (!mayAcceptFinal(by, { starter, self, approver })) throw Object.assign(new Error(`only the owner, the manager, the session that started ${name} or, while no manager can answer, ${name} itself accepts its final result (by: "manager-agent" | "owner"${starter ? ` | "${starter}"` : ''})`), { status: 403 });
      const rec = { at: new Date(now()).toISOString(), by, ...(self ? { self: true } : {}), ...(why ? { note: String(why).slice(0, 300) } : {}) };
      save({ ...load(), [name]: rec });
      note({ session: name, type: 'accepted', ...rec });
      return rec;
    },
    // true once per acceptance (a reopen drops the record, so a later one counts again)
    claimReadyToClose(name) {
      if (!has(name) || load()[name].closeTold) return false;
      const all = load();
      save({ ...all, [name]: { ...all[name], closeTold: new Date(now()).toISOString() } });
      return true;
    },
    // -> true when there was a record to drop
    reopen(name, { by = 'unknown', why = '' } = {}) {
      if (!has(name)) return false;
      const all = { ...load() };
      delete all[name];
      save(all);
      note({ session: name, type: 'reopened', by, why: String(why).slice(0, 300) });
      return true;
    },
  };
}
