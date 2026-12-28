// Sessions a session opened and did not close (owner 2026-12-28: "all agent have that rule that when done in the harness they close, or
// progressively they close, tmux session that they opened"; swarm-test-coverage-review said done with 13 finished agents still open).
// done-check.js (P2) sends a `STATUS: done` parent back once per child, with the park call. It only asks: ghosty still closes nothing
// by itself (owner 2026-10-30, bug-9e811bf0). Pure.
import { lastStatus } from './status-honesty.js';

// A child has finished when it is idle and its own last line says nothing more will happen without its opener. running / waiting: it is
// still at work. needs-owner / needs-manager: parking it would hide a question asked of someone else.
export const FINISHED_KINDS = ['done', 'failed', 'blocked', 'needs-starter'];

// rows: the live tmux sessions [{ name, opener, requestedBy, state, busy, draft, attached, skip, text }]
// -> { finished: [names], working: [names] } among those `parent` opened. -O (requestedBy 'owner'), attached and skipped (manager,
// paused) sessions are in neither list; so are sessions of another opener, and those the owner or the dashboard started.
export function openChildrenOf(parent, rows = []) {
  const finished = [], working = [];
  for (const r of rows) {
    if (r.opener !== parent || r.name === parent || r.requestedBy === 'owner' || r.skip || r.attached) continue;
    if (r.busy || r.draft || !['idle', 'done'].includes(r.state)) working.push(r.name);
    else if (FINISHED_KINDS.includes(lastStatus(r.text)?.kind)) finished.push(r.name);
    else working.push(r.name);   // no closing line (not started yet), running, waiting, needs-owner
  }
  return { finished: finished.sort(), working: working.sort() };
}

export function openChildrenMessage(names, port = 7777) {
  return `Done check: you opened ${names.join(', ')}: finished but still open. A session is closed by the one that opened it, so close each before you end done (the conversation is kept and can be resumed; never tmux kill): ${names.map((n) => `curl -sS -X POST http://127.0.0.1:${port}/api/sessions/${encodeURIComponent(n)}/park -H 'content-type: application/json' -d '{}'`).join(' ; ')}. First read a result you have not taken over yet, and answer a question one asks you. Park only these, never a session you did not open. If a park is refused or one has to stay open, say which and why on your STATUS line. Then restate your STATUS line.`;
}
