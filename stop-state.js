// Stop state from facts (owner, 2026-11-11 evening: "counting is good, but how do we fix it"). The harness decides what a stop IS from what it knows,
// not from the word the session wrote: a stop with a live background job, an open integration / deploy id, a queued or granted lease ticket, a worker
// session the session started that still runs, or a named time not yet passed is RUNNING (its own job / worker) or WAITING (not its own) whatever the line says (blocked, failed, done, none).
// Only a stop with none of these facts and a blocked / failed line reaches the manager as a block. Pure; manager.js calls it at every stop,
// server.js builds the facts (stopFacts). Journal fields on the stall row: said, computed, stateReasons.
export const STATE_KINDS = ['background job', 'integration', 'lease ticket', 'worker session', 'time'];
// said: the STATUS kind the session wrote ('blocked' | 'done' | 'failed' | 'waiting' | 'needs-owner' | ... | '' for none).
// facts: { bgJobs: number, integrations: [id], tickets: [id], workers: [name], timeMs: number|null }.
export function computeStopState({ said = '', facts = {}, now = Date.now() } = {}) {
  const said0 = String(said || '').toLowerCase() || 'none';
  const reasons = [];
  if ((facts.bgJobs || 0) > 0) reasons.push({ kind: 'background job', id: String(facts.bgJobs) });
  for (const id of facts.integrations || []) reasons.push({ kind: 'integration', id });
  for (const id of facts.tickets || []) reasons.push({ kind: 'lease ticket', id });
  for (const id of facts.workers || []) reasons.push({ kind: 'worker session', id });
  if (Number.isFinite(facts.timeMs) && facts.timeMs > now) reasons.push({ kind: 'time', id: new Date(facts.timeMs).toISOString().slice(11, 16) + ' UTC' });
  // statuses the facts may overrule: a wait written as blocked / failed / done, or a stop with no status. needs-owner / needs-manager / waiting stay as written.
  const overrulable = ['blocked', 'failed', 'done', 'none'].includes(said0);
  // the table's first true row: work of the session's own (a background job, a worker it started) is `running`; something not its own (lane request,
  // lease ticket, a named time) is `waiting`
  const own = reasons.some((r) => r.kind === 'background job' || r.kind === 'worker session');
  const computed = reasons.length && overrulable ? (own ? 'running' : 'waiting') : said0;
  return { said: said0, computed, reasons, mismatch: computed !== said0 };
}
// Pure: does an open lane request the STATUS line NAMES count as the stopper's wait? A done line quotes ids as evidence, so there it counts only
// when it may be the stopper's own (2026-11-29: a session was told it waited on two requests of others that its done line quoted). Any other line
// names what it depends on, whoever queued it. A Mac / cloud session (`mac:...`) is not stored by name on its requests: any external one may be its own.
// Auto ship (auto-ship.js, owner 2026-12-06): a lane request the harness filed on a done stop is not the session's wait; the session hears back
// only if it comes back. Counting it turned the done line into a `waiting` push-back, and the waiting line then drew every merge / restart line.
export const isAutoShipRequest = (r) => r?.by === 'auto-ship';
export function namedRequestCounts(r, name, said = '') {
  if (!r || (r.state !== 'queued' && r.state !== 'running')) return false;
  if (isAutoShipRequest(r)) return false;
  if (String(said).toLowerCase() !== 'done') return true;
  return r.session === name || r.forSession === name || (String(name).includes(':') && r.origin === 'external');
}
// the dependency text a parked wake reads (own-jobs.js parkedDeps): integration ids, ticket ids, the time
export function waitingText(reasons) {
  return `waiting: ${reasons.map((r) => (r.kind === 'integration' ? `integration ${r.id}` : r.kind === 'lease ticket' ? `lease ticket ${r.id}` : r.kind === 'time' ? `until ${r.id}` : r.kind === 'worker session' ? `worker ${r.id}` : 'background job')).join(', ')}`;
}
// a done line while the harness sees running / waiting facts: not accepted as done
export function doneWhileMessage(c) {
  const what = c.reasons.map((r) => `${r.kind}${r.id && r.kind !== 'background job' ? ` ${r.id}` : ''}`).join(', ');
  return `Status check: your STATUS says ${c.said === 'none' ? 'nothing' : c.said}, but the harness sees ${what}: that is ${c.computed}, not ${c.said === 'none' ? 'a stop' : c.said}. Restate it as `
    + (c.computed === 'running' ? '`STATUS: running: <job id / worker names> — <what is left>` (work of yours still goes)' : '`STATUS: waiting: <integration / deploy id, lease ticket, session, or a time>` (something not yours that ends by itself)')
    + '. `done` only when nothing of yours runs and nothing you depend on is open; the goal check is asked after that. One push only.';
}
