// Harness v2 step 1 (docs/HARNESS-V2-PLAN.md): one task id joins a request of the owner to everything done for it.
// The id is handed out with the session's goal (goal-check.js createGoalStore: a new goal = a new task), the integration lane
// stamps it on every request of that session (`task` on the request, `--task` for a Mac / cloud request), and each step lands
// as one line of <stateDir>/tasks.jsonl: { at, task, kind, session?, ... }. Kinds: goal, request, lane (a lane state: merged,
// deployed, returned, ...), live (the running version after a deploy, step 2), reopened (step 3: a failed post-deploy check; the task
// stays open until a later deploy is proven, and the goal gate refuses a done line meanwhile), done (the session's done line),
// linked (this task is the fix of another task's tester reopen) and linked-pass (on that other task: the fix is confirmed, which
// closes the reopen; tester-worker.js link / --confirms).
// `node scripts/task.js <id>` prints a task's record; it is the durable proof the done check and the owner can read.
// Append-only: a line is ~300 bytes, a few hundred a day. Switch: manager.json `taskIds: false` stops new ids (server.js).
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { createTextCache } from './json-file-cache.js';

export const FILE_NAME = 'tasks.jsonl';
export const TASK_RE = /^T-\d{6}-[0-9a-f]{6}$/;
export const isTaskId = (s) => typeof s === 'string' && TASK_RE.test(s);
// T-<yymmdd>-<6 hex>: short enough to read aloud on a phone, dated so the owner sees its age
export function newTaskId(now = Date.now(), rand = () => randomBytes(3).toString('hex')) {
  return `T-${new Date(now).toISOString().slice(2, 10).replace(/-/g, '')}-${rand()}`;
}

// Pure: lines -> the task's summary { task, session, goal, requests[], merged[], deployed[], live, reopened, done, events }
export function summarize(task, events) {
  const ev = events.filter((e) => e.task === task);
  const by = (k) => ev.filter((e) => e.kind === k);
  const lane = by('lane');
  const reqs = [...new Set([...by('request'), ...lane].map((e) => e.request).filter(Boolean))];
  const last = (l) => l[l.length - 1] || null;
  return {
    task, session: ev.find((e) => e.session)?.session || null, goal: by('goal')[0]?.goal || null, requests: reqs,
    merged: lane.filter((e) => e.state === 'merged' || e.mergeSha).map((e) => ({ request: e.request, sha: e.mergeSha || null, at: e.at })).filter((x, i, a) => a.findIndex((y) => y.request === x.request) === i),
    deployed: lane.filter((e) => e.state === 'deployed').map((e) => ({ request: e.request, deploy: e.deploy || null, version: e.version || null, at: e.at })),
    live: last(by('live')), tested: last(by('tested')), reopened: by('reopened').length, done: last(by('done')), events: ev.length,
  };
}

const sameLine = (a, b) => !!a && String(a).replace(/\s+/g, ' ').trim() === String(b).replace(/\s+/g, ' ').trim();
// a tester reopen of the line (number and wording) a link or its close names
export const sameFailure = (o, l) => o.cause === 'tester' && o.line === l.line && sameLine(o.lineText, l.lineText);

// A "Done when" line that only waits on a date (2026-11-30): the manager or the owner defers it. A row is `deferred` { line, lineText,
// until }, the latest one per line number and wording counts, `until: null` removes it. Before that day (Europe/Zurich) the line is not
// tested and cannot reopen; from that day it is a line like any other, and an earlier reopen of it that nothing closed is open again.
export const DEFER_MAX_DAYS = 90;
export const deferDay = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(ms);
const has = (list, line, text) => (list || []).some((p) => p.line === String(line) && sameLine(p.text, text));

export function deferralsOf(events) {
  const latest = new Map();
  for (const e of events) if (e.kind === 'deferred' && e.line && e.lineText) latest.set(`${e.task}|${e.line}|${e.lineText.replace(/\s+/g, ' ').trim()}`, e);
  return [...latest.values()].filter((e) => e.until);
}

// whether a tester has looked at a task line since `row`: passed or covered it, or reopened it
const judgedSince = (events, row, line, text) => events.slice(events.indexOf(row) + 1).some((e) => e.task === row.task
  && ((e.kind === 'tested' && (has(e.passed, line, text) || has(e.covered, line, text)))
    || (e.kind === 'reopened' && e.cause === 'tester' && e.line === line && sameLine(e.lineText, text))));

// Pure: deferrals whose day has come and that no tester has looked at since (passed it, or reopened it again)
export function dueDeferrals(events, today) {
  return deferralsOf(events).filter((d) => today >= d.until && !judgedSince(events, d, d.line, d.lineText));
}

// A line a tester held because other requests of the task had not landed (2026-11-30): a `held` row { request, lines: [{line, text}],
// parts }. Pure: the held rows that still have a line no tester has judged since, each with only those lines
export function pendingHolds(events) {
  return events.filter((e) => e.kind === 'held').flatMap((e) => {
    const lines = (e.lines || []).filter((l) => !judgedSince(events, e, l.line, l.text));
    return lines.length ? [{ ...e, lines }] : [];
  });
}

// Pure: `task` is an earlier round of `session`, which is on `current` now. Not when the session never had it (another's task)
export const earlierRound = (events, { task, session, current }) => !!session && isTaskId(current) && task !== current
  && events.some((e) => e.task === task && e.kind === 'goal' && e.session === session);

// every reopen notice carries it: a follow-up started without -R gets a new id and the old record is never updated
export const followUpHint = (task) => (isTaskId(task) ? `A new session that takes this over is started with \`cbsession -R ${task}\` plus your usual cbsession options: it keeps the task id.` : '');

export function createTasks({ stateDir, now = Date.now, log = console } = {}) {
  const file = join(stateDir, FILE_NAME);
  const seen = new Set();   // done lines already recorded (same task + line): the done check sees one turn many times
  const text = createTextCache(file);
  const read = () => { try { return text().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
  function record(task, kind, data = {}) {
    if (!isTaskId(task) || !kind) return null;
    const e = { at: new Date(now()).toISOString(), task, kind, ...data };
    try { mkdirSync(stateDir, { recursive: true }); appendFileSync(file, JSON.stringify(e) + '\n'); } catch (err) { log.error?.('[tasks] record', err.message); return null; }
    return e;
  }
  return {
    file, record, read,
    history: (task) => read().filter((e) => e.task === task),
    summary: (task) => summarize(task, read()),
    // the current task, when `task` is an earlier round of the session that nothing is waiting on (no open reopen, held or deferred
    // line): an old id typed again files new work under it, and its testers then recheck old lines. else null
    staleFor(task, session, current) {
      const ev = read().filter((e) => e.task === task);
      if (!earlierRound(ev, { task, session, current })) return null;
      const owes = this.openReopen(task) || pendingHolds(ev).length || deferralsOf(ev).some((d) => deferDay(now()) < d.until) || dueDeferrals(ev, deferDay(now())).length;
      return owes ? null : current;
    },
    // the lines of a task that are deferred today
    deferred: (task) => deferralsOf(read().filter((e) => e.task === task)).filter((d) => deferDay(now()) < d.until),
    everDeferred: (task) => read().some((e) => e.task === task && e.kind === 'deferred'),
    // the done line of a session's task, once per distinct line
    done(task, { session, line, kind }) {
      if (!isTaskId(task)) return null;
      const key = task + createHash('sha1').update(String(line || '')).digest('hex').slice(0, 12);
      if (seen.has(key)) return null;
      seen.add(key);
      if (read().some((e) => e.task === task && e.kind === 'done' && e.line === String(line || '').slice(0, 400))) return null;
      return record(task, 'done', { session, status: kind, line: String(line || '').slice(0, 400) });
    },
    // step 3: a failed post-deploy check reopens the task. Once per task + request + cause: returns the event when it is new (the
    // caller wakes the session then), null when it was already recorded.
    reopen(task, { session = null, request = null, cause, detail = '', line = null, lineText = null } = {}) {
      if (!isTaskId(task) || !cause) return null;
      if (read().some((e) => e.task === task && e.kind === 'reopened' && e.request === request && e.cause === cause)) return null;
      return record(task, 'reopened', { session, request, cause, detail: String(detail || '').slice(0, 300), ...(line ? { line: String(line) } : {}), ...(lineText ? { lineText: String(lineText) } : {}) });
    },
    // A tester reopen that no tester can clear any more (testers off for the repo since, owner 2026-11-30 mycodebox): the owner or the
    // manager closes it explicitly, with evidence that the line now holds. A deploy alone never does (manager 2026-11-30).
    // line: close that line's reopen only; none: every open tester reopen of the task. -> the event, or null when nothing was open.
    closeReopen(task, { by, evidence, line = null } = {}) {
      if (!isTaskId(task) || !by || String(evidence || '').trim().length < 20) return null;
      const open = this.openReopens(task).filter((o) => o.cause === 'tester' && (!line || o.line === String(line)));
      if (!open.length) return null;
      return record(task, 'reopen-closed', { by: String(by), evidence: String(evidence).trim().slice(0, 600), ...(line ? { line: String(line) } : {}), closes: open.map((o) => o.request || null) });
    },
    // the reopen still open: the last one with no later proof (a live match, or a deploy whose live answer is not a mismatch)
    openReopen(task) { return this.openReopens(task).at(-1) || null; },
    openReopens(task) {
      if (!isTaskId(task)) return [];
      let open = [];
      for (const e of read()) {
        if (e.task !== task) continue;
        if (e.kind === 'reopened') open.push(e);
        // (a pass says nothing about the lines it was told were deferred: their reopen stays)
        else if (e.kind === 'tested' && e.verdict === 'pass') open = open.filter((o) => o.cause === 'tester' && o.lineText && has(e.deferred, o.line, o.lineText));
        // a tester's reopen is closed by a tester pass (the next deploy starts a new tester), or by a tester that records that same line
        // as passed next to another verdict (found-bug): same number and wording, since a later round has a "line 1" of its own
        else if (e.kind === 'tested') open = open.filter((o) => !(o.cause === 'tester' && o.lineText && (e.passed || []).some((p) => p.line === o.line && sameLine(p.text, o.lineText))));
        // or by a confirmed fix in a linked task, which has its own wording: the row copies this reopen's line and wording
        // (a tester's close carries `upTo`, when it was briefed: a failure seen later than that stays open)
        else if (e.kind === 'linked-pass') open = open.filter((o) => !(sameFailure(o, e) && !(e.upTo && o.at > e.upTo)));
        // or by the owner or the manager, with evidence (closeReopen): the tester reopens before it, of that line when it names one
        else if (e.kind === 'reopen-closed') open = open.filter((o) => !(o.cause === 'tester' && o.at <= e.at && (!e.line || o.line === e.line)));
        // a return cleared by a later green run (lane-red-run.js) closes its own reopen and says nothing about any other
        else if (e.kind === 'lane' && e.cleared) open = open.filter((o) => !(o.cause === 'returned_after_deploy' && o.request === e.request));
        // the others also by a good deploy
        else if ((e.kind === 'live' && e.verdict === 'match') || (e.kind === 'lane' && e.state === 'deployed')) open = open.filter((o) => o.cause === 'tester' || (e.kind === 'lane' && e.request === o.request));
      }
      const waiting = this.deferred(task);
      return open.filter((o) => !(o.cause === 'tester' && o.lineText && waiting.some((d) => d.line === o.line && sameLine(d.lineText, o.lineText))));
    },
    // the links of a fixing task whose reopen on the other task is still open: [{ link, reopen }], one per task and line
    openLinks(task) {
      const found = new Map();
      for (const l of read()) {
        if (l.task !== task || l.kind !== 'linked') continue;
        const reopens = this.openReopens(l.fixes).filter((o) => sameFailure(o, l));   // all of them: one close takes them all
        if (reopens.length) found.set(`${l.fixes}|${l.line}`, { link: l, reopens });
      }
      return [...found.values()];
    },
    // the running version after a deploy (step 2): verdict match | mismatch | unknown | failed (a self-deploy restart that failed)
    live(r, { verdict, running = null, reason = null, hosts = null } = {}) {
      if (!isTaskId(r?.task) || !verdict) return null;
      return record(r.task, 'live', { session: r.forSession || r.session || null, request: r.id, repo: r.repo, verdict, sha: r.deployed?.sha || r.selfDeploy?.newSha || r.mergeSha || null,
        ...(running ? { running } : {}), ...(hosts ? { hosts } : {}), ...(reason ? { reason: String(reason).slice(0, 200) } : {}) });
    },
    // a lane notice -> one line (the request and what it proves)
    lane(r, event) {
      if (!isTaskId(r?.task) || !event?.state) return null;
      const d = r.deployed || {};
      if (event.state === 'deployed' && d.live?.verdict) this.live(r, { verdict: d.live.verdict, hosts: { match: d.live.match.length, mismatch: d.live.mismatch.map((h) => `${h.host}/${h.service}`), unknown: d.live.unknown.map((h) => `${h.host}/${h.service}`) } });
      return record(r.task, 'lane', { session: r.forSession || r.session || null, request: r.id, repo: r.repo, branch: r.branch, state: event.state,
        ...(event.state === 'deployed' && r.clearedBy ? { cleared: r.clearedBy.headId } : {}),
        ...(r.mergeSha ? { mergeSha: r.mergeSha } : {}), ...(event.state === 'deployed' ? { deploy: d.id || r.deployId || null, version: d.version || r.deployVersion || null, scope: r.deployScope || null } : {}),
        ...(r.reason && event.final ? { reason: String(r.reason).slice(0, 200) } : {}) });
    },
  };
}
