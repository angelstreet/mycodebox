// Wake sessions when their own job ends (round 9, item 11). A session that ends its turn with `STATUS: blocked|waiting: <its own long job>`
// (a pid, a log file, a run id, a deploy id, or just "waiting on the final score_matrix run") is not asking the owner anything; nothing
// would wake it when the job finishes. The manager identifies the job, watches it and, when it ends, types "your <job> finished at <time>,
// continue" into the session (text, then Enter as a separate tmux call: server.js sendKeys pastes, waits, then sends Enter).
//   (a) a deploy id        -> the deploy runner's queue state
//   (b) a pid in the line, or the child processes of the pane's agent (other than the agent itself) -> /proc/<pid>
//   (c) a log file in the line -> its mtime stops changing for `stableMin` minutes (sooner when a completion marker is in its tail)
// A job started detached (nohup, setsid, disown, a trailing &) cannot be seen by the harness: the session is flagged in the feed.
import { heldByDraft } from './check-guard.js';
import { stat, open } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep, isAbsolute } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { sensitivePath } from './merge-policy.js';
import { jobRefs, hasRef, waitsOnOwnJob, DETACHED_RE } from './job-refs.js';
import { integrationText, isFinal, normRequest } from './integration-notify.js';
import { pendingText } from './deploy-live.js';
import { waitIds, runState } from './wait-ids.js';
import { waitsOnOther } from './lane-red-run.js';
import { forbiddenMatch } from './stall.js';
export { jobRefs, hasRef, waitsOnOwnJob };

// Descendants of `pid` in a ps table { children: Map<ppid, pid[]>, args: Map<pid, string> }, nearest first, the agent itself excluded.
export function descendants(pid, table, limit = 40) {
  const out = [], seen = new Set([pid]);
  let level = [pid];
  for (let depth = 0; level.length && depth < 6 && out.length < limit; depth++) {
    const next = [];
    for (const p of level) for (const c of table.children?.get(p) || []) { if (seen.has(c)) continue; seen.add(c); out.push(c); next.push(c); }
    level = next;
  }
  return out;
}
// A shell or a short-lived helper the agent's own tools run is not "the job": only children whose command line is not a bare shell / sleep / ps.
// The agent runtime's own permanent process-group guard is infrastructure, not session work: minimax-code spawns
// `node --input-type=module --eval` at startup to kill its group when it disconnects, and a STATUS word that happens to sit inside that
// command line ("live" in "keepalive", "table" in "system32") pinned the session to `running` for ever (2026-11-13, bug-d2023d2f).
// An inline node module is the node twin of the `node -e` helper above: it is a script the runtime wrote, never the session's job.
const HELPER_RE = /^(?:\S*\/)?(?:bash|zsh|sh|fish|dash|sleep|ps|tmux|cat|tail|head|grep|git|node -e|node --input-type=module --eval|python3? -c)(?:\s|$)/;
export const jobPids = (pid, table) => descendants(pid, table).filter((c) => !HELPER_RE.test(String(table.args?.get(c) || '').trim()));

const COMPLETION_RE = /\b(?:done|finished|complete[d]?|all (?:tests )?passed|exit(?:ed)?(?: code)? \d+|exit status \d+|Traceback \(most recent|error summary|\d+ passed|saved to)\b/i;
const GENERIC_WORDS = new Set(['waiting', 'blocked', 'final', 'run', 'runs', 'job', 'jobs', 'process', 'finish', 'finishes', 'finished', 'complete', 'completes', 'completed', 'running', 'progress', 'until', 'tests', 'test', 'build', 'task', 'script', 'with', 'that', 'this', 'from', 'then', 'before', 'after', 'done', 'still', 'status', 'ends', 'end']);
const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16) + ' UTC';

// ---- Parked-session wake (harness review 2026-11-11, Q5 item 5; docs/REFERENCE.md "Parked-session wake") ----
// A stop on STATUS blocked / waiting that the own-job watch does not follow is "parked": what its line names is read at park time and re-read
// every parkPollMs; one wake when a dependency changed (and still holds after the grace) or at the stop's maximum age.
const INT_IDS = /\bint-[0-9a-z]{6,40}\b/gi;
const BUG_IDS = /\bbug-[0-9a-f]{8}\b/gi;
const HOST_DEVICE = /\b([a-z][a-z0-9-]*[a-z0-9])\/(device\d+)\b/gi;
const AT_TIME = /\b(?:until|after|from)\s+~?(\d{1,2}):(\d{2})\s*UTC\b/i;
// the done-line tail (`bugs: reported bug-x`, `closing review: ...`) names what was filed, not what the session waits on
export const dependencyText = (text) => String(text || '').split(/\s[·|]\s|\bbugs?:|\bclosing review:/i)[0];
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Pure. STATUS text (+ the lease view, for the resource names it knows) -> [{ kind, id, label }].
export function parkedDeps(text, view = null, { now = Date.now() } = {}) {
  const t = dependencyText(text), deps = [], seen = new Set();
  const add = (kind, id, label) => { const k = `${kind}:${id}`; if (id && !seen.has(k)) { seen.add(k); deps.push({ kind, id, label }); } };
  for (const m of t.matchAll(INT_IDS)) add('integration', m[0].toLowerCase(), `integration ${m[0]}`);
  const w = waitIds(t);
  if (w.ticket) add('ticket', w.ticket, `lease ticket ${w.ticket}`);
  if (w.lease) add('lease', w.lease, `lease ${w.lease}`);
  if (w.script) add('script', w.script, `run ${w.script}`);
  const r = jobRefs(t);
  if (r.deploy) add('deploy', r.deploy, `queue entry ${r.deploy}`);
  for (const m of t.matchAll(BUG_IDS)) add('bug', m[0].toLowerCase(), m[0].toLowerCase());
  for (const m of t.matchAll(HOST_DEVICE)) add('resource', `${m[1]}/${m[2]}`.toLowerCase(), `${m[1]}/${m[2]}`);
  const known = new Set([...(view?.leases || []), ...(view?.tickets || [])].flatMap((x) => x.resources || []).filter((x) => x && x.length >= 4 && !['*', 'server', 'frontend'].includes(x)));
  for (const res of known) if (new RegExp(`(?:^|[^\\w/-])${esc(res)}(?![\\w/-])`, 'i').test(t)) add('resource', res.toLowerCase(), res);
  const at = AT_TIME.exec(t);
  if (at && Number(at[1]) < 24) { const d = new Date(now); d.setUTCHours(Number(at[1]), Number(at[2]), 0, 0); let ms = d.getTime(); if (ms < now - 3600e3) ms += 86400e3; add('time', String(ms), `${at[1].padStart(2, '0')}:${at[2]} UTC`); }
  return deps;
}

// Pure. May a STATUS blocked / waiting stop be parked? Never with an open owner ask, never on a hard-floor status; a forbidden-topic status only
// when it names a system id (integration, ticket, lease, run, queue entry, bug): then its words describe a queue, not an ask.
const SYSTEM_DEPS = new Set(['integration', 'ticket', 'lease', 'script', 'deploy', 'bug']);
export function parkGate(text, { openAsk = false, floor = () => null, forbidden = () => null, status = 'waiting' } = {}) {
  const t = dependencyText(text);
  if (openAsk) return { ok: false, why: 'open owner ask' };
  // STATUS running names the session's own job or worker: a floor word in it describes that job, not an owner action (2026-12-13:
  // "running: navskel-androidtv (remove wrong stand-in pictures)" matched "remove", was never parked and sat 9 h after the worker finished)
  if (/^running$/i.test(String(status || ''))) return { ok: true };
  const f = floor(t);
  if (f) return { ok: false, why: `hard floor: ${f}` };
  const fb = forbidden(t);
  if (fb && !parkedDeps(t).some((d) => SYSTEM_DEPS.has(d.kind))) return { ok: false, why: `forbidden topic: ${fb}` };
  return { ok: true };
}

// Pure. Is `res` held right now by a lease that is not the session's own? A host lease blocks its devices and a device lease blocks its host.
export function resourceHeld(res, view, session = '') {
  const mine = (l) => { const who = `${l.session || ''} ${l.agent || ''}`.toLowerCase(); return !!session && who.includes(String(session).toLowerCase()); };
  const r = String(res).toLowerCase();
  return (view?.leases || []).some((l) => (l.mode || 'exclusive') === 'exclusive' && !mine(l) && (l.resources || []).some((x) => {
    const y = String(x).toLowerCase();
    return y === r || r.startsWith(`${y}/`) || y.startsWith(`${r}/`);
  }));
}

// Grant notice (owner 2026-11-11: mobile-orchtnet-owner held lease 1a79f027 for 30 min without knowing its ticket was granted).
// Pure. A ticket that left the queue -> the session's own lease on the ticket's resources (the grant), or null. `res`: the ticket's resources
// read at park time; `since`: ms of the park (a lease the session already held before is not this grant).
export function grantOf(view, session, { res = [], since = 0 } = {}) {
  const s = String(session || '').toLowerCase();
  if (!s) return null;
  const mine = (l) => `${l.session || ''} ${l.agent || ''}`.toLowerCase().split(/[\s:]+/).includes(s);
  const want = res.map((x) => String(x).toLowerCase());
  const hit = (l) => !want.length || (l.resources || []).some((x) => { const y = String(x).toLowerCase(); return want.some((w) => y === w || y.startsWith(`${w}/`) || w.startsWith(`${y}/`)); });
  const l = (view?.leases || []).filter((x) => mine(x) && hit(x) && (!x.sinceMs || x.sinceMs >= since - 120e3)).sort((a, b) => (b.sinceMs || 0) - (a.sinceMs || 0))[0];
  if (!l) return null;
  const until = Number.isFinite(l.ttlLeftMin) ? Date.now() + l.ttlLeftMin * 60e3 : null;
  return { leaseId: String(l.id), resources: l.resources || [], untilMs: until };
}
export const grantText = (ticket, g, hhmmOf) => `harness: your claim ${ticket} was granted: ${(g.resources || []).join(', ') || 'the resource'}${g.untilMs ? ` until ${hhmmOf(g.untilMs)}` : ''} (lease ${g.leaseId}). It is yours now and the device sits idle: use it at once (the lease env is set by vpt-lease, check with vpt-lease validate ${g.leaseId}), release it when done. If you no longer need it, release it now.`;

// deps: { now, procRoot, table: () => ps table, agentPid: (session) => pid|null, deployState: (id) => { state, finished }|null,
//         integrationState: async (id) => lane request { state, ... } | null (GET /api/integration/requests/:id),
//         stillWaiting: (session, stopAt) => bool, send: (session, text) => Promise, record: (event) => Promise, log: (rec) => void }
// Queue-backed kinds: watched by API state (lane request / deploy queue), never by pid or log, so "detached" is meaningless for them.
const QUEUE_KINDS = new Set(['integration', 'deploy', 'script', 'lease']);

export function createOwnJobs({ hasDraft = async () => false, now = () => Date.now(), procRoot = '/proc', table = async () => ({ children: new Map(), args: new Map() }), agentPid = async () => null,
  liveTruth = async () => null, deployState = () => null, integrationState = async () => null, startedAt = async () => new Map(), stillWaiting = () => true, canSend = () => true, scriptRun = async () => null, leaseState = async () => null, idleMs = () => null, staleMin = 20, nudgeGapMin = 30, maxRunMin = 120, send = async () => {}, record = async () => {}, log = () => {}, stableMin = 5, maxAgeH = 12, roots = () => [],
  // parked-session wake: leaseView: async () => lease view, bugState: async (id) => 'open'|'fixed'|...|null, busy: (session) => live background work,
  // sendParked: (session, text) => Promise (by: harness), parkMode: () => 'off'|'dry'|'live'
  leaseView = async () => null, bugState = async () => null, busy = () => false, sendParked = null, parkMode = () => 'off',
  // worker sessions (2026-12-13): workersOf: (session) => [names of the sessions it started], sessionState: (name) => 'working' | 'done' | ... | null (gone)
  workersOf = () => [], sessionState = () => null,
  parkPollMs = 60e3, parkGraceMin = 3, parkMaxAgeMin = 60, grantMaxAgeMin = 180, parkPerHour = 2, grantGraceMin = 5, busyHoldMin = 10, heldAlertMin = 15,
  // store: { load: () => { [session]: watch } | null, save: (obj) => void }. A server restart used to forget every watch (2026-11-29: a session told
  // "you are woken when it is live" was never woken: the dashboard restarted 2 min after its watch, before the deferred host restart caught up).
  store = null } = {}) {
  const persist = () => { if (!store) return; try { store.save(Object.fromEntries([...watched].map(([k, w]) => [k, { job: w.job, stopAt: w.stopAt, key: w.key ?? null, since: w.since, flagged: !!w.flagged }]))); } catch { /* best effort: a failed save only loses the watch on the next restart */ } };
  class Persisted extends Map { set(k, v) { super.set(k, v); persist(); return this; } delete(k) { const r = super.delete(k); if (r) persist(); return r; } }
  const watched = new Persisted();   // session -> { job, stopAt, key, since, ... }
  // restored after a restart: adopted by manager.js on the first sight of the same stop (restored / adopt), else dropped by tick (stillWaiting)
  try { for (const [k, w] of Object.entries(store?.load?.() || {})) if (w?.job && now() - (Number(w.since) || 0) < maxAgeH * 3600e3) Map.prototype.set.call(watched, k, { ...w, seenRunning: false, lastMtime: null, stableSince: null, restored: true }); } catch { /* unreadable store: start empty */ }
  // a zombie is finished: /proc/<pid>/stat is "pid (comm) S ...", the state follows the last ")"
  const alive = (pid) => {
    if (!Number.isInteger(pid) || pid < 2 || !existsSync(`${procRoot}/${pid}`)) return false;
    const m = /\)\s+(\S)/.exec(readSafe(`${procRoot}/${pid}/stat`));
    return !(m && (m[1] === 'Z' || m[1] === 'X'));
  };

  async function identify(session, { text, cwd, stopAt, paneText = '' }) {
    const refs = jobRefs(text);
    const job = { text: String(text || '').slice(0, 200), refs, kind: null, pids: [], path: null, id: null, label: null };
    const detached = refs.detached || DETACHED_RE.test(String(paneText));
    if (refs.integration) {
      job.kind = 'integration'; job.id = refs.integration; job.label = `integration ${refs.integration}`;
      // Only an explicit STATUS field narrows a wait. Keep it on the persisted job, not the shared lane request.
      const fields = String(text).split('·').slice(1).map((s) => s.trim()).filter((s) => /^hosts\b/i.test(s));
      if (fields.length === 1 && /^hosts\s+/i.test(fields[0])) {
        const hosts = fields[0].replace(/^hosts\s+/i, '').toLowerCase().split(/\s*,\s*/);
        if (hosts.every((h) => /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(h) && h !== 'all')) job.requiredHosts = [...new Set(hosts)];
      }
    }
    else if (waitIds(text).script) { const id = waitIds(text).script; job.kind = 'script'; job.id = id; job.label = `run ${id}`; }
    else if (waitIds(text).ticket || waitIds(text).lease) { const w = waitIds(text); job.kind = 'lease'; job.id = w.ticket || w.lease; job.leaseKind = w.ticket ? 'ticket' : 'lease'; job.label = `lease ${w.ticket ? 'ticket' : 'id'} ${job.id}`; }
    else if (refs.deploy) { job.kind = 'deploy'; job.id = refs.deploy; job.label = `deploy ${refs.deploy}`; }
    // A bg_<id> handle is the agent harness's OWN background task (mcode "Tasks", claude bg_ jobs). The harness that
    // started it wakes the session when it ends, so ghosty has neither a pid nor a log to watch and must not flag it:
    // "the harness cannot see it" was wrong, it is the harness that owns it. Recognised here so the flag is not raised.
    else if (refs.watcher) { job.kind = 'task'; job.id = refs.watcher; job.harnessOwned = true; job.label = `harness task ${refs.watcher}`; job.detached = false; }
    else if (refs.pid) { job.kind = 'pid'; job.pids = [refs.pid]; job.label = `job (pid ${refs.pid})`; }
    else if (refs.path) {
      const abs = isAbsolute(refs.path) ? refs.path : refs.path.startsWith('~/') ? resolve(homedir(), refs.path.slice(2)) : resolve(cwd || '.', refs.path);
      const ok = !sensitivePath(abs) && [cwd, tmpdir(), '/tmp', homedir(), ...roots()].filter(Boolean).some((r) => abs === resolve(r) || abs.startsWith(resolve(r) + sep));
      if (ok && !/\.\.(?:\/|$)/.test(refs.path)) { job.kind = 'log'; job.path = abs; job.label = `job (log ${refs.path})`; }
    }
    if (!job.kind) {
      // a run id, or no reference at all: the child processes of the pane's agent
      const ap = await agentPid(session);
      const tb = ap ? await table() : null;
      let pids = ap && tb ? jobPids(ap, tb) : [];
      if (refs.run && tb) { const named = pids.filter((p) => String(tb.args.get(p) || '').includes(refs.run)); if (named.length) pids = named; }
      if (pids.length) { job.kind = 'tree'; job.pids = pids.slice(0, 20); job.label = refs.run ? `run ${refs.run}` : 'job'; if (tb && pids.some((p) => DETACHED_RE.test(String(tb.args.get(p) || '')))) job.detached = true; }
    }
    // a harness-owned task is never detached, even if the pane text happens to contain an ampersand or "tmux new-session -d"
    // a lane request or a deploy is a queue entry watched by API state, with no process to detach: the words nohup / setsid / "&" in the pane
    // (or in a reply that merely discusses them) do not make it a detached job
    job.detached = job.harnessOwned || QUEUE_KINDS.has(job.kind) ? false : (detached || job.detached || false);
    return job;
  }

  async function watch(session, { text, cwd = null, stopAt = now(), paneText = '', key = null } = {}) {
    const job = await identify(session, { text, cwd, stopAt, paneText });
    const w = { job, stopAt, key, since: now(), seenRunning: false, lastMtime: null, stableSince: null, flagged: false };
    // a pid or a process tree counts as ended only after it was seen running: a pid that is not alive here (another host, already gone) is unseeable
    if (job.kind === 'pid' || job.kind === 'tree') { w.seenRunning = job.pids.some((p) => alive(p)); if (!w.seenRunning) { job.unseen = true; } }
    watched.set(session, w);
    parked.delete(session);   // the own-job watch follows this stop; a parked entry of an older stop is over
    if (job.kind === 'log') await stateOf(w);   // remembers the mtime now: quiet time counts from the stop, not from the first tick
    // a harness-owned task is not flaggable: the agent's own harness wakes it, and ghosty cannot see it either way
    if ((!job.kind || job.detached || job.unseen) && !job.harnessOwned) {
      w.flagged = true;
      await record({ key: `job:unseen:${session}`, title: `${session} waits on a job the harness cannot see`,
        body: job.detached ? `its job runs detached (nohup / setsid / disown / &), so the manager cannot tell when it ends: ${job.text}` : job.unseen ? `the pid named in its STATUS is not running on this host, so the manager cannot tell when the job ends: ${job.text}` : `STATUS names no pid, log or run id and the agent has no child process: ${job.text}`, url: `/?s=${encodeURIComponent(session)}`, priority: 'default' }).catch(() => {});
    }
    log({ type: 'own_job_watch', session, job: job.kind || 'unknown', label: job.label, detached: !!job.detached, harnessOwned: !!job.harnessOwned });
    return { kind: job.kind, label: job.label, detached: !!job.detached, unseen: !!job.unseen, harnessOwned: !!job.harnessOwned, pid: job.pids?.[0] ?? null };
  }
  // a parked wake dropped before it was sent leaves a record (why: moved-on / final-accepted / session-removed), so a lost wake is visible
  const forget = (session, why = 'moved-on', extra = {}) => {
    watched.delete(session);
    const p = parked.get(session);
    if (!p) return;
    parked.delete(session);
    log({ type: 'parked_wake_dropped', session, stopAt: p.stopAt, why, due: !!p.due, parkedMin: Math.round((now() - (p.since ?? now())) / 60e3), deps: (p.deps || []).map((d) => `${d.kind}:${d.id}`), ...extra });
  };
  // a watch restored from the store, for the session's stop with this key (manager.js re-attaches its stop id): -> stopAt | null
  const restored = (session, key) => { const w = watched.get(session); return w?.restored && key && w.key === key ? w.stopAt : null; };
  const jobOf = (session) => watched.get(session)?.job || null;

  // -> { state: 'running'|'ended'|'unknown', at?: ms, summary }
  async function stateOf(w) {
    const j = w.job, t = now();
    if (j.kind === 'integration') {
      let r = null; try { r = await integrationState(j.id); } catch { /* the lane is unreachable: unknown, try again next tick */ }
      if (!r) return { state: 'unknown', summary: `integration ${j.id}: not found` };
      r = normRequest(r);   // lane fields -> session fields (deployScope -> deploy, endedAt -> finishedAt, ISO -> ms, live.tail -> tail while running)
      // returned with other merges and another session is named to fix the red run: it ends when the lane marks it landed
      if (waitsOnOther(r)) return { state: 'running', summary: `integration ${j.id} waits on ${r.redRun.fixer}, named to fix its red test run` };
      const lt = isFinal(r.state) && r.state === 'deployed' ? await liveTruth({ request: r }).catch(() => null) : null;
      const scoped = j.requiredHosts && r.state === 'deployed' && r.deployed?.scope !== 'self';
      if (scoped && (r.deployed?.id || r.deployId) && (!lt || lt.state === 'unknown')) {
        return { state: 'running', summary: `${j.label}: host restart status unavailable` };
      }
      if (lt?.state === 'pending') {
        if (!scoped || !lt.hosts?.length) return { state: 'running', summary: `${j.label} deployed, ${pendingText(lt)}` };
        const hosts = lt.hosts.filter((h) => j.requiredHosts.includes(h.host.toLowerCase()));
        if (hosts.length) return { state: 'running', summary: `${j.label} deployed, ${pendingText({ ...lt, hosts })}` };
        // The global deploy is still pending. Don't use the all-live suffix or tell this session to wait again.
        const summary = `No restart pending for ${j.requiredHosts.join(', ')}. Continue verification. ${pendingText(lt)}`;
        return { state: 'ended', at: t, summary, text: `${integrationText(r)} ${summary}` };
      }
      if (isFinal(r.state)) return { state: 'ended', at: Number(r.finishedAt || r.updatedAt) || t, summary: `integration ${j.id} ${r.state}`, text: integrationText(lt ? { ...r, liveTruth: lt } : r) };
      return { state: 'running', summary: `integration ${j.id} is ${r.state}${r.step ? ` (${r.step})` : ''}` };
    }
    if (j.kind === 'script') {
      let row = null; try { row = await scriptRun(j.id); } catch { /* platform unreachable: unknown, try again next tick */ }
      const r = runState(row, { now: t, maxRunMin });
      if (r.state === 'unknown') return { state: 'unknown', summary: `run ${j.id}: not found on the platform` };
      if (r.state === 'running') return { state: 'running', summary: `run ${j.id} is ${r.status}` };
      return { state: 'ended', at: r.at || t, summary: `run ${j.id} ended ${r.status}`, text: `your run ${j.id} ended ${r.status} at ${hhmm(r.at || t)}${r.message ? ` (${r.message})` : ''}, continue` };
    }
    if (j.kind === 'lease') {
      let r = null; try { r = await leaseState(j.id, j.leaseKind); } catch { /* unknown */ }
      if (!r) return { state: 'unknown', summary: `${j.label}: not found` };
      if (r.state === 'waiting' || r.state === 'held') return { state: 'running', summary: `${j.label} is ${r.state}` };
      const what = r.state === 'granted' ? 'was granted' : r.state === 'released' ? 'was released' : r.state === 'gone' ? 'is no longer queued (granted or dropped)' : `was dropped (${r.state})`;
      return { state: 'ended', at: r.at || t, summary: `${j.label} ${what}`, text: `your ${j.label} ${what} at ${hhmm(r.at || t)}${r.leaseId ? ` (lease ${r.leaseId})` : ''}, continue` };
    }
    if (j.kind === 'deploy') {
      const d = deployState(j.id);
      if (!d) return { state: 'unknown', summary: `deploy ${j.id}: not in the queue` };
      const ltd = d.state === 'done' ? await liveTruth({ deployId: j.id }).catch(() => null) : null;
      if (ltd?.state === 'pending') return { state: 'running', summary: `deploy ${j.id} done, ${pendingText(ltd)}` };
      if (['done', 'failed', 'cancelled', 'canceled', 'error'].includes(d.state)) return { state: 'ended', at: d.finished || t, summary: `deploy ${j.id} ${d.state}`, ...(ltd?.state === 'live' && ltd.skipped?.length ? { text: `deploy ${j.id} is now live on every host: the deferred restart of ${ltd.skipped.join(', ')} ran, continue` } : {}) };
      return { state: 'running', summary: `deploy ${j.id} is ${d.state}` };
    }
    if (j.kind === 'pid' || j.kind === 'tree') {
      const live = j.pids.filter((p) => alive(p));
      if (live.length) { w.seenRunning = true; return { state: 'running', summary: `${j.label} is still running (pid ${live.slice(0, 3).join(', ')})` }; }
      if (!w.seenRunning) return { state: 'unknown', summary: `${j.label}: never seen running` };
      return { state: 'ended', at: t, summary: `${j.label} has ended` };
    }
    if (j.kind === 'log') {
      let st; try { st = await stat(j.path); } catch { return { state: 'unknown', summary: `${j.label}: the file does not exist yet` }; }
      if (w.lastMtime !== st.mtimeMs) { w.lastMtime = st.mtimeMs; w.stableSince = t; }
      const quiet = (t - Math.max(st.mtimeMs, w.stableSince || 0)) / 60000;
      let marker = false;
      try { const fh = await open(j.path, 'r'); try { const len = Math.min(4096, st.size); const buf = Buffer.alloc(len); await fh.read(buf, 0, len, st.size - len); marker = COMPLETION_RE.test(buf.toString('utf8')); } finally { await fh.close(); } } catch { /* unreadable tail: the quiet time decides */ }
      if (quiet >= stableMin || (marker && quiet >= 1)) return { state: 'ended', at: st.mtimeMs, summary: `${j.label} stopped changing${marker ? ' and shows a completion marker' : ''}` };
      return { state: 'running', summary: `${j.label} was written ${Math.round(quiet)} min ago` };
    }
    return { state: 'unknown', summary: 'job not identified' };
  }


  // ---- parked sessions ----
  const parked = new Map();   // session -> { stopAt, since, status, text, deps: [{ ...dep, before, changedAt, change }], checkedAt }
  const parkedSent = new Map();   // session -> [ms] of parked wakes (dry ones too), for the per-hour cap
  const overAtParkWoken = new Set();   // `${session} ${kind}:${id}`: a dependency already over at park time is told once, not on every re-stop
  // already over when the session stopped (2026-11-30, decentralized: "waiting: integration X" 50 min after X was live): the session did not know
  const OVER_AT_PARK = new Set(['integration', 'deploy', 'script', 'bug', 'session']);
  // a wake that is due but held (busy pane, cannot type) or dropped is written once per stop and reason, so the health check can see it
  const held = (session, p, why, extra = {}) => { p.held ??= {}; if (p.held[why]) return; p.held[why] = now(); log({ type: 'parked_wake_held', session, stopAt: p.stopAt, why, ...extra }); };
  // a wake still held after heldAlertMin is told to the manager once per stop: the session sits on a STATUS that is no longer true
  const alertHeld = async (session, p, t) => {
    if (!p.held || p.heldAlerted) return;
    const since = Math.min(...Object.values(p.held));
    if (t - since < heldAlertMin * 60e3) return;
    p.heldAlerted = true;
    const why = Object.keys(p.held).join(', '), min = Math.round((t - since) / 60e3);
    log({ type: 'parked_wake_stuck', session, stopAt: p.stopAt, dep: p.due, why, heldMin: min });
    try { await record({ key: `parked:held:${session}:${p.stopAt}`, title: `${session}: wake held ${min} min`,
      body: `${p.due} changed but ${session} was not told (${why}): its STATUS still says it waits on it. Check the pane (a draft, a paused session) and tell it.` }); } catch { /* best effort */ }
  };
  // -> { state: 'open'|'changed'|'unknown', change? } of one dependency now. ctx caches the lease view for one sweep.
  async function depNow(d, session, ctx) {
    const t = now();
    try {
      if (d.kind === 'integration') { const r0 = await integrationState(d.id); if (!r0) return { state: 'unknown' }; const r = normRequest(r0); if (r.state === 'deployed' && (await liveTruth({ request: r }).catch(() => null))?.state === 'pending') return { state: 'open', v: 'not live' }; return isFinal(r.state) ? { state: 'changed', change: `${d.label} ended (${r.state})` } : { state: 'open', v: r.state }; }
      if (d.kind === 'deploy') { const x = deployState(d.id); if (!x) return { state: 'unknown' }; return ['done', 'failed', 'cancelled', 'canceled', 'error'].includes(x.state) ? { state: 'changed', change: `${d.label} ended (${x.state})` } : { state: 'open', v: x.state }; }
      if (d.kind === 'script') { const r = runState(await scriptRun(d.id), { now: t, maxRunMin }); return r.state === 'ended' ? { state: 'changed', change: `${d.label} ended ${r.status}` } : { state: r.state === 'running' ? 'open' : 'unknown' }; }
      if (d.kind === 'bug') { const st = await bugState(d.id); if (!st) return { state: 'unknown' }; return st !== 'open' ? { state: 'changed', change: `${d.label} was resolved (${st})` } : { state: 'open', v: st }; }
      if (d.kind === 'session') { const st = sessionState(d.id); return st === 'working' ? { state: 'open', v: 'working' } : { state: 'changed', change: st ? `${d.label} ended its turn (it is ${st}, no longer working)` : `${d.label} is closed` }; }
      if (d.kind === 'time') return Number(d.id) <= t ? { state: 'changed', change: `the time you named (${d.label}) has passed` } : { state: 'open' };
      ctx.view ??= await leaseView().catch(() => null);
      const v = ctx.view;
      if (!v) return { state: 'unknown' };
      if (d.kind === 'ticket') {
        const tk = (v.tickets || []).find((x) => String(x.id).toLowerCase() === d.id);
        if (!tk) {
          const g = grantOf(v, session, { res: d.res || [], since: d.parkedAt || 0 });
          return g ? { state: 'changed', grant: g, change: `${d.label} was granted` } : { state: 'changed', change: `${d.label} left the queue (granted or ended)` };
        }
        if (tk.state && tk.state !== 'waiting') return { state: 'changed', change: `${d.label} was ${tk.state}` };
        return { state: 'open', v: tk.position ?? null, first: tk.position === 1 };
      }
      if (d.kind === 'lease') return (v.leases || []).some((x) => String(x.id) === d.id) ? { state: 'open', v: 'held' } : { state: 'changed', change: `${d.label} was released` };
      if (d.kind === 'resource') return resourceHeld(d.id, v, session) ? { state: 'open', v: 'held' } : { state: 'open', v: 'free' };
    } catch { /* a source is unreachable: unknown, try again next sweep */ }
    return { state: 'unknown' };
  }
  // A resource is a change only from held (at park time) to free; a ticket only when it reaches position 1 from further back.
  function changeOf(d, s) {
    if (s.state === 'changed') return s.change;
    if (d.kind === 'resource' && d.before === 'held' && s.v === 'free') return `${d.label} is free (no lease holds it)`;
    if (d.kind === 'ticket' && s.first && Number(d.before) > 1) return `${d.label} reached position 1`;
    return null;
  }

  // park(session, { text, stopAt, status }) -> { deps, parked } . The caller (manager.js) has already applied the floor / ask gates.
  async function park(session, { text = '', stopAt, status = 'waiting' } = {}) {
    if (parkMode() === 'off') { parked.delete(session); return { parked: false, deps: [] }; }
    const ctx = {};
    ctx.view = await leaseView().catch(() => null);
    const deps = parkedDeps(text, ctx.view, { now: now() });
    // A worker the session started is a dependency (2026-12-13: `running: <worker> — waiting for its report` was parked with no dependency, so a
    // worker that ended without messaging its starter left it parked until the age backstop). One that still works, or one the line names.
    if (/^(?:waiting|running|blocked)$/i.test(String(status || 'waiting'))) {
      const line = dependencyText(text);
      for (const w of workersOf(session) || []) if (w && w !== session && !deps.some((d) => d.kind === 'session' && d.id === w) && (sessionState(w) === 'working' || new RegExp(`(?:^|[^\\w-])${esc(w)}(?![\\w-])`, 'i').test(line))) deps.push({ kind: 'session', id: w, label: `your worker ${w}` });
    }
    for (const d of deps) {
      const s = await depNow(d, session, ctx); d.before = s.state === 'open' ? s.v : s.state; if (s.state === 'changed') { d.before = 'changed'; d.overAtPark = s.change; }
      if (d.kind === 'session' && s.state === 'open') overAtParkWoken.delete(`${session} session:${d.id}`);   // it works again: its next stop is news
      if (d.kind === 'ticket') { d.parkedAt = now(); d.res = ((ctx.view?.tickets || []).find((x) => String(x.id).toLowerCase() === d.id)?.resources || []).slice(0, 8); }
    }
    // a needs-manager / done stop is parked for its ticket grants only: the manager owns the rest of it (no age backstop, no other dependency)
    const grantOnly = !/^(?:waiting|running|blocked)$/i.test(String(status || 'waiting'));
    if (grantOnly) { for (let i = deps.length - 1; i >= 0; i--) if (deps[i].kind !== 'ticket' || deps[i].before === 'changed') deps.splice(i, 1); if (!deps.length) { parked.delete(session); return { parked: false, deps }; } }
    parked.set(session, { stopAt, since: now(), status: String(status || 'waiting').toLowerCase(), grantOnly, text: String(text).slice(0, 300), deps, checkedAt: 0, device: deps.some((d) => d.kind === 'resource' || d.kind === 'ticket') });
    log({ type: 'parked_watch', session, stopAt, status, deps: deps.map((d) => ({ kind: d.kind, id: d.id, before: d.before ?? null })) });
    return { parked: true, deps };
  }

  async function parkedTick() {
    const out = [], mode = parkMode();
    if (mode === 'off') { parked.clear(); return out; }
    const ctx = {};
    for (const [session, p] of [...parked]) {
      if (!stillWaiting(session, p.stopAt)) { if (p.due) held(session, p, 'moved-on', { dep: p.due }); else log({ type: 'parked_dropped', session, stopAt: p.stopAt, why: 'moved-on', parkedMin: Math.round((now() - p.since) / 60e3) }); parked.delete(session); continue; }
      const t = now();
      if (t - p.checkedAt < parkPollMs) continue;
      p.checkedAt = t;
      let reason = null;
      for (const d of p.deps) {
        if (d.before === 'changed') {   // already over at park time: told once per dependency, after the grace (a ticket / lease the session's own claim handles)
          const k = `${session} ${d.kind}:${d.id}`;
          // a worker already told as stopped that works again is watched afresh: its next stop is a change
          if (d.kind === 'session' && overAtParkWoken.has(k) && sessionState(d.id) === 'working') { overAtParkWoken.delete(k); d.before = 'working'; d.overAtPark = null; continue; }
          if (!OVER_AT_PARK.has(d.kind) || overAtParkWoken.has(k) || t - p.since < parkGraceMin * 60e3) continue;
          reason = { kind: 'change', dep: d, overKey: k, text: `${d.overAtPark || `${d.label} was over`}, already before you stopped (your STATUS still waits on it)` }; d.changedAt ??= p.since; break;
        }
        const now0 = await depNow(d, session, ctx);
        const c = changeOf(d, now0);
        // a grant waits grantGraceMin: the session's own --wait claim usually wakes it within 0-4 min (5 of 6 grants on 2026-11-11); the 6th sat 30 min
        if (now0.grant && d.kind === 'ticket') { d.grantAt ??= t; if (t - d.grantAt >= grantGraceMin * 60e3) { reason = { kind: 'grant', dep: d, grant: now0.grant, text: grantText(d.id, now0.grant, hhmm) }; break; } continue; }
        if (!c) { d.changedAt = null; continue; }   // flapped back (a freed device was taken again): the grace starts over
        d.changedAt ??= t; d.change = c;
        if (t - d.changedAt >= parkGraceMin * 60e3) { reason = { kind: 'change', dep: d, text: `${c} at ${hhmm(d.changedAt)}` }; break; }
      }
      const ageMin = (t - p.since) / 60e3;
      if (!reason && ageMin >= parkMaxAgeMin && !p.grantOnly) reason = { kind: 'age', text: null };
      if (!reason && p.grantOnly && ageMin >= grantMaxAgeMin) { parked.delete(session); continue; }
      if (!reason) continue;
      // the gates of a manager reply, re-checked right before typing
      p.due = reason.dep ? `${reason.dep.kind}:${reason.dep.id}` : reason.kind;
      if (!canSend(session)) { held(session, p, 'cannot-type', { dep: p.due }); await alertHeld(session, p, t); continue; }
      // a grant is told even to a busy pane (the busy task is often the --wait claim holding the lease). Other wakes wait for the background work at
      // most busyHoldMin: shells of a stuck subagent kept 'decentralized' busy from 07:20 and its integration wake was held all morning (2026-11-30)
      if (busy(session) && reason.kind !== 'grant') {
        p.busySince ??= t;
        if (t - p.busySince < busyHoldMin * 60e3) { held(session, p, 'busy', { dep: p.due }); continue; }
      } else p.busySince = null;
      const hour = (parkedSent.get(session) || []).filter((x) => t - x < 3600e3);
      if (hour.length >= parkPerHour) { log({ type: 'parked_wake_capped', session, perHour: hour.length }); continue; }
      const st = p.status === 'blocked' ? 'blocked' : 'waiting';
      // a change detail that names a forbidden word (an integration "deployed", a ticket "dropped") falls back to the neutral form
      if (reason.kind === 'change' && forbiddenMatch(reason.text)) reason.text = `${reason.dep.label} changed at ${hhmm(reason.dep.changedAt)}`;
      const text = reason.kind === 'grant' ? reason.text : reason.kind === 'change'
        ? `harness: ${reason.text} while you were parked on STATUS ${st}. Re-check and continue; if it still blocks you, end with a STATUS that names the id you wait on.`
        : `harness: you have been parked on STATUS ${st} for ${ageMin >= 120 ? `${Math.round(ageMin / 60)} h` : `${Math.round(ageMin)} min`} and nothing you named changed. Re-check it now and continue if it no longer blocks you${p.device ? '; for a device, take a free equivalent with vpt-lease claim <env> --any <group> --wait' : ''}; otherwise end with a STATUS that names the id you wait on.`;
      if (forbiddenMatch(text)) { parked.delete(session); log({ type: 'parked_skip', session, why: 'forbidden topic in the wake text', text }); continue; }
      if (!stillWaiting(session, p.stopAt)) { parked.delete(session); continue; }
      const rec = { session, stopAt: p.stopAt, why: reason.kind, dep: reason.dep ? `${reason.dep.kind}:${reason.dep.id}` : null, parkedMin: Math.round(ageMin), text, ...(reason.grant ? { lease: reason.grant.leaseId } : {}) };
      if (mode === 'dry') { parked.delete(session); parkedSent.set(session, [...hour, t]); if (reason.overKey) overAtParkWoken.add(reason.overKey); log({ type: 'parked_wake_dry', ...rec }); out.push({ ...rec, dry: true }); continue; }
      if (await heldByDraft(hasDraft, session)) continue;   // still parked: asked again on a later check
      if (!stillWaiting(session, p.stopAt)) { parked.delete(session); continue; }
      try { await (sendParked || send)(session, text); } catch (e) { log({ type: 'parked_wake_failed', session, error: e.message }); continue; }
      parked.delete(session); parkedSent.set(session, [...hour, t]); if (reason.overKey) overAtParkWoken.add(reason.overKey);
      log({ type: 'parked_wake', ...rec, ...(p.held ? { heldMin: Math.round((t - Math.min(...Object.values(p.held))) / 60e3) } : {}) });
      out.push(rec);
    }
    return out;
  }
  const parkedOf = (session) => parked.get(session) || null;

  // Every tick: wake the sessions whose job ended. A session that moved on, or whose pane has a draft, is dropped / left alone (stillWaiting).
  async function tick() {
    const woke = [];
    for (const [session, w] of [...watched]) {
      if (!stillWaiting(session, w.stopAt)) { watched.delete(session); continue; }
      if ((!w.job.kind || w.job.unseen) && !w.job.harnessOwned) { const n = await staleNudge(session, w); if (n) woke.push(n); continue; }
      if (w.job.harnessOwned) continue;   // the agent's own harness wakes it; ghosty has nothing to watch and must not type into it
      if (!canSend(session)) continue;   // a draft in the input box, a paused session: try again next tick
      if (now() - w.since > maxAgeH * 3600e3) { watched.delete(session); log({ type: 'own_job_giveup', session, job: w.job.label }); continue; }
      const s = await stateOf(w);
      if (s.state !== 'ended') { if (s.state === 'unknown') { const n = await staleNudge(session, w, s); if (n) woke.push(n); } continue; }
      // an integration wake carries the lane's outcome (same text as the guarded send of integration-notify.js)
      const text = s.text || `your ${w.job.label} finished at ${hhmm(s.at || now())}, continue`;
      // the session may have moved on, been paused or started a draft while the state was read: check again right before typing
      if (!stillWaiting(session, w.stopAt)) { watched.delete(session); continue; }
      if (!canSend(session)) continue;
      if (await heldByDraft(hasDraft, session)) continue;   // the live pane, read last: canSend sees a cached draft only
      if (!stillWaiting(session, w.stopAt)) { watched.delete(session); continue; }
      try { await send(session, text); } catch (e) { log({ type: 'own_job_wake_failed', session, job: w.job.label, error: e.message }); continue; }
      watched.delete(session);
      log({ type: 'own_job_wake', session, job: w.job.label, kind: w.job.kind, finishedAt: new Date(s.at || now()).toISOString(), text });
      woke.push({ session, text });
    }
    try { woke.push(...await parkedTick()); } catch (e) { log({ type: 'parked_tick_failed', error: e.message }); }
    return woke;
  }

  // Staleness sweep: STATUS waiting, pane quiet for staleMin, no live child process, nothing in the line still pending -> one nudge,
  // at most one per nudgeGapMin per session. Never to a session that moved on (stillWaiting) or has a draft (canSend); never while a job is alive.
  const nudged = new Map();   // session -> ms of the last nudge
  async function staleNudge(session, w, known = null) {
    const t = now();
    if (t - w.since < staleMin * 60000 || t - (nudged.get(session) || 0) < nudgeGapMin * 60000) return null;
    const idle = idleMs(session);
    if (idle == null || idle < staleMin * 60000 || !canSend(session)) return null;
    try {
      if (known?.state === 'running') return null;
      if (w.job.kind === 'pid' || w.job.kind === 'tree') { if (w.job.pids.some((p) => alive(p))) return null; }
      if (await hasLiveChild(session, { text: w.job.text, turnStart: w.stopAt })) return null;
      if (!stillWaiting(session, w.stopAt) || !canSend(session)) return null;
      const text = 'nothing you wait on is still running: check the result and continue';
      if (await heldByDraft(hasDraft, session) || !stillWaiting(session, w.stopAt)) return null;
      await send(session, text);
      nudged.set(session, t);
      log({ type: 'own_job_stale_nudge', session, job: w.job.label || 'unknown', idleMin: Math.round(idle / 60000), text });
      return { session, text };
    } catch (e) { log({ type: 'own_job_wake_failed', session, job: w.job.label, error: e.message }); return null; }
  }

  // For the manager's self-check ("is the run finished?"): what is known about the session's own job right now, or null.
  async function progressOf(session) {
    const w = watched.get(session);
    if (!w || !w.job.kind) return null;
    const s = await stateOf(w);
    return s.state === 'unknown' ? null : `${s.summary}${s.state === 'ended' ? ` (at ${hhmm(s.at || now())})` : ''}.`;
  }
  // does the agent of `session` have a live child process (a job of its own) right now?
  // A words-only STATUS ("waiting on the final score_matrix run") is the session's own job only when a child process of the agent either has a specific word
  // of the STATUS line (or the run id) in its command line, or started after the turn began (`turnStart`, ms). Any other child is someone else's.
  async function hasLiveChild(session, { text = '', turnStart = null } = {}) {
    const ap = await agentPid(session);
    if (!ap) return false;
    const tb = await table();
    const kids = jobPids(ap, tb);
    if (!kids.length) return false;
    const words = [...new Set(String(text).toLowerCase().match(/[a-z0-9_][a-z0-9_.-]{3,}/g) || [])].filter((w) => !GENERIC_WORDS.has(w));
    if (kids.some((p) => { const a = String(tb.args.get(p) || '').toLowerCase(); return words.some((w) => a.includes(w)); })) return true;
    if (turnStart) { const at = await startedAt(kids); if (kids.some((p) => at.get(p) > turnStart)) return true; }
    return false;
  }
  return { watch, forget, restored, tick, jobOf, progressOf, hasLiveChild, park, parkedTick, parkedOf, _watched: watched, _parked: parked };
}

function readSafe(p) { try { return readFileSync(p, 'utf8'); } catch { return ''; } }
