// Stage 5 of the five stages (owner 2026-11-29): after a deploy (final `deployed`, or `merged` when nothing deploys) a tester that is
// not the developer checks the task's "Done when" lines on the live dev version, keeps proof, and ends with a verdict:
//   pass       the task's lines hold on live dev (recorded `tested` on the task; it clears an open reopen)
//   reopen     a "Done when" line is not met: the task is reopened with the same developer (tasks.reopen, cause `tester`) and woken
//   found-bug  something else is broken (the tester filed it): recorded, the task is not reopened. `passed` names the lines the tester
//              saw pass: that closes an earlier tester reopen of the same line, nothing else does
// Afterwards the session that posted it may add dated notes (`--note`, a later check); a note is its own row and changes nothing else.
// The tester posts it with scripts/tester-verdict (POST /api/tester/verdict, loopback). It must not be the developer session.
// A line that only waits on a date is deferred by the manager or the owner (`defer`, scripts/tester-defer): until that day the brief
// marks it, a reopen for it is refused, a pass does not close it, and a run whose every line is deferred starts no tester. From the day,
// `onDue` (a server tick) starts one tester for it when no deploy has started one since.
// Mode in manager.json `testerWorker.mode` (or a bare string): 'dry' (default: one row per due request in <state>/tester/runs.jsonl,
// nothing started), 'live' (starts the tester session with cbsession), 'off'; `testerWorker.liveRepos` [names] limits live to those
// repos, the others stay dry. `testerWorker.dirs` { repo: main checkout } names
// where a tester of that repo starts (cbsession makes its own worktree); a repo without one is skipped with a row that says so.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isTaskId as isTask, deferDay, dueDeferrals, DEFER_MAX_DAYS } from './tasks.js';
import { lastStatus, markCut } from './status-honesty.js';

export const VERDICTS = ['pass', 'reopen', 'found-bug'];
export const TESTER_PREFIX = 'tester-';
export const NOTE_MAX = 2000;

// Pure: the final lane notice -> why no tester is due ('' = due)
export function notDue(r, e) {
  if (!e?.final) return 'not final';
  if (!(r.state === 'deployed' || (r.state === 'merged' && !r.deployScope))) return `state ${r.state}`;
  if (r.docsOnly) return 'docs only';
  if (!isTask(r.task)) return 'no task';
  const dev = r.forSession || r.session;
  if (!dev) return 'no developer session';
  if (String(dev).startsWith(TESTER_PREFIX)) return 'the developer is a tester';
  return '';
}

// the id of a dated run (onDue): the deployed request plus the day, with a tester name of its own
const DUE_ID = /-due-(\d{4}-\d{2}-\d{2})$/;
export const testerName = (r) => { const id = String(r.id), due = DUE_ID.exec(id)?.[1];
  return `${TESTER_PREFIX}${id.replace(DUE_ID, '').replace(/^int-/, '').slice(-10)}${due ? `-due-${due.slice(5)}` : ''}`; };

// Pure. What replaces the task-line checks on a tester's done line (bug-ff51720d: the brief quotes the tested task's "Done when" lines, so the
// done check took them for the tester's own and a correct `reopen` could never end done). The recorded verdict is the fact:
// { ok } when the line names the verdict this tester recorded, else { ok: false, problem }.
export function testerDone(text, { request, verdict = null }) {
  const st = lastStatus(text);
  if (st?.kind !== 'done') return null;
  if (!verdict) return { ok: false, request, verdict, problem: `no tester verdict is recorded for ${request}` };
  if (!new RegExp(`\\btester verdict\\W+${verdict}(?![\\w-])`, 'i').test(st.text)) return { ok: false, request, verdict, problem: `the done line does not name the recorded verdict (${verdict})` };
  return { ok: true, request, verdict };
}
export function testerDoneMessage(t) {
  const end = `end with \`STATUS: done — tester verdict ${t.verdict || '<pass|reopen|found-bug>'} for ${t.request}\``;
  return `Status check: you are the tester of ${t.request} and your done line is not accepted: ${t.problem}. `
    + (t.verdict ? `Then ${end}.` : `Post it once with scripts/tester-verdict --request ${t.request} --verdict pass|reopen|found-bug --proof "...", then ${end}.`)
    + ' The tested task\'s "Done when" lines need not pass for your done. One push only.';
}

const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
// Pure: the lines of a run that a task's active deferrals cover -> [{ line, text, until }]
export const heldLines = (lineTexts = [], deferrals = []) => lineTexts.flatMap((text, i) => {
  const d = deferrals.find((x) => x.line === String(i + 1) && oneLine(x.lineText) === oneLine(text));
  return d ? [{ line: String(i + 1), text, until: d.until }] : [];
});

// Pure: the tester's brief
export function testerBrief(r, { goal = '', parts = [], url = '', deferred = [] } = {}) {
  const dev = r.forSession || r.session;
  const mark = (i) => { const d = deferred.find((x) => x.line === String(i + 1)); return d ? `[DEFERRED until ${d.until}: do not test it, never reopen for it] ` : ''; };
  const lines = parts.length ? parts.map((p, i) => `${i + 1}. ${mark(i)}${p}`).join('\n') : '(none recorded: test the goal itself, as one line)';
  return `You are the TESTER of task ${r.task}, not its developer (${dev}). Do not edit, commit or push code; do not message ${dev}.

Goal of the task: ${goal || '(not recorded)'}
Done when:
${lines}
${deferred.length ? 'A DEFERRED line waits on its date (set by the manager or the owner): leave it out; `pass` means every other line holds.\n' : ''}
What landed: integration ${r.id}, ${r.repo} ${r.branch || ''} merged as ${String(r.mergeSha || '').slice(0, 12)}${r.state === 'deployed' ? `, deployed (${r.deployScope || 'deploy'})` : ', merged (no deploy)'}.

Do this:
1. For each "Done when" line, check it on the live dev version (the deployed service, its URL, its API, a headless browser run
   per the vpt-headless-verify skill for a web page). Keep the proof: a screenshot path, a command and its output, a run id.
   A line you cannot check from here: say why, it is not a pass.
2. End with exactly one verdict, posted once:
   scripts/tester-verdict --request ${r.id} --verdict pass --proof "<per line: n. evidence>"
   scripts/tester-verdict --request ${r.id} --verdict reopen --line <n> --proof "<what failed, with the evidence>"
   scripts/tester-verdict --request ${r.id} --verdict found-bug --bug <found-bug id> [--passed <n,n>] --proof "<evidence>"
   reopen = a "Done when" line is not met (the developer gets the task back); found-bug = something else broke (file it first).
   With found-bug, --passed lists the numbers of the lines above you checked and saw pass, only those: it closes an earlier reopen of
   such a line. Leave out any line you did not see pass.
   Never claim, fix or resolve a bug you file, however small: it is sent to another session (this replaces the fix-it-yourself rule).
   A check you finish after the verdict: scripts/tester-verdict --request ${r.id} --note "<what you saw>" (adds a dated note, changes nothing).
3. The "Done when" lines above are what you test, not your own: once your verdict is recorded you end done, also on reopen.
   Your last line: STATUS: done — tester verdict <verdict> for ${r.id}${url ? ` (dashboard ${url})` : ''}.`;
}

export function createTesterWorker({ stateDir, mode = () => 'dry', dirOf = () => null, goalOf = async () => ({ goal: '', parts: [] }),
  startSession = async () => {}, sendToSession = async () => {}, reopen = () => null, record = () => null, deferredOf = () => [], everDeferred = () => false, requestOf = () => null, now = Date.now, log = console } = {}) {
  const dir = join(stateDir, 'tester');
  const file = join(dir, 'runs.jsonl');
  const iso = () => new Date(now()).toISOString();
  const read = () => { try { return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
  const write = (row) => { try { mkdirSync(dir, { recursive: true }); appendFileSync(file, JSON.stringify({ at: iso(), ...row }) + '\n'); } catch (e) { log.error?.('[tester]', e.message); } return row; };
  const runOf = (request) => read().filter((x) => x.request === request && x.kind === 'run').at(-1) || null;

  // the lane's final notice -> a row (dry / skipped) or a started tester (live); once per request
  async function onLane(r, e, given = null) {
    const m = mode(r?.repo);
    if (m === 'off' || !e?.final) return null;
    const why = notDue(r, e);
    if (why) return null;
    if (runOf(r.id)) return null;
    const dev = r.forSession || r.session, name = testerName(r);
    let base = { kind: 'run', request: r.id, task: r.task, repo: r.repo, developer: dev, tester: name, state: r.state, mergeSha: r.mergeSha || null };
    const cwd = dirOf(r.repo);
    if (!cwd) return write({ ...base, mode: m, started: false, skipped: `no testerWorker.dirs entry for ${r.repo}` });
    let g = given || { goal: '', parts: [] };
    if (!given) try { g = (await goalOf(dev, r.task)) || g; } catch { /* the brief says not recorded */ }
    const lineTexts = (g.parts || []).length ? g.parts : [g.goal].filter(Boolean);   // the numbering the verdict speaks of
    const deferred = heldLines(lineTexts, deferredOf(r.task));
    const brief = testerBrief(r, { ...g, deferred });
    base = { ...base, goal: markCut(g.goal, 2000), deployScope: r.deployScope || null, lineTexts, ...(deferred.length ? { deferred } : {}) };
    if (deferred.length && deferred.length === lineTexts.length) return write({ ...base, mode: m, started: false, skipped: `every line is deferred (first due ${deferred.map((d) => d.until).sort()[0]})` });
    if (m !== 'live') return write({ ...base, mode: 'dry', started: false, parts: (g.parts || []).length, wouldStart: { name, cwd } });
    const promptFile = join(dir, 'briefs', `${name}.md`);
    // the row comes first: a self deploy restarts this server while cbsession is still starting the tester (bug-f5c9906e)
    write({ ...base, mode: 'live', started: false, starting: true, parts: (g.parts || []).length, promptFile });
    try {
      mkdirSync(join(dir, 'briefs'), { recursive: true });
      writeFileSync(promptFile, brief);
      await startSession({ name, cwd, promptFile });
    } catch (err) { return write({ ...base, mode: 'live', started: false, error: String(err?.message || err).slice(0, 300) }); }
    return write({ ...base, mode: 'live', started: true, parts: (g.parts || []).length, promptFile });
  }

  // A deferred line whose day has come: one tester per task, unless a run of the task started on or after that day (a deploy's, or this
  // one's). It gets the wording of the run the line was deferred from: the developer's stored goal may be a later round by then.
  async function onDue(events = []) {
    const out = [];
    for (const d of dueDeferrals(events, deferDay(now()))) {
      const rows = read().filter((x) => x.kind === 'run' && x.task === d.task);
      if (rows.some((x) => deferDay(Date.parse(x.at)) >= d.until)) continue;
      const from = rows.filter((x) => x.request === d.request).at(-1);
      if (!from?.lineTexts?.length) continue;
      const r = { id: `${d.request.replace(DUE_ID, '')}-due-${d.until}`, task: d.task, repo: from.repo, session: from.developer,
        state: from.state, deployScope: from.deployScope || (from.state === 'deployed' ? 'deploy' : null), mergeSha: from.mergeSha };
      const row = await onLane(r, { final: true }, { goal: from.goal || '', parts: from.lineTexts });
      if (row) out.push(row);
    }
    return out;
  }

  // a later check by whoever posted the verdict: a `note` row beside it. No task event, no reopen, no wake
  function addNote(b) {
    const { request, by = '' } = b, text = String(b.note).trim();
    if (['verdict', 'line', 'bug', 'passed', 'proof'].some((k) => b[k] != null)) return { status: 400, body: { ok: false, error: 'a note goes alone (--request and --note): it cannot change the verdict' } };
    const v = read().find((x) => x.kind === 'verdict' && x.request === request);
    if (!v) return { status: 404, body: { ok: false, error: `no tester verdict for ${request}: a note is added to a posted verdict` } };
    if (!by || by !== v.by) return { status: 403, body: { ok: false, error: `a note comes from the session that posted the verdict (${v.by})` } };
    if (!text || text.length > NOTE_MAX) return { status: 400, body: { ok: false, error: `a note is 1 to ${NOTE_MAX} characters` } };
    return { status: 200, body: { ok: true, note: write({ at: iso(), kind: 'note', request, task: v.task, by, note: text }) } };
  }

  // POST /api/tester/verdict -> { status, body }
  async function verdict(b = {}) {
    if (b.note != null) return addNote(b);
    const { request, verdict: v, bug = null, by = '' } = b;
    const line = b.line == null ? null : String(b.line).trim();
    const proof = String(b.proof || '').trim();
    if (!VERDICTS.includes(v)) return { status: 400, body: { ok: false, error: `verdict must be one of ${VERDICTS.join(', ')}` } };
    let run = runOf(request);
    // no row (written before the fix by a process the restart cut): rebuild it from the lane's request when the sender is its tester
    if (!run && by) {
      const r = await Promise.resolve(requestOf(request)).catch(() => null);
      if (r?.task && by === testerName(r) && mode(r.repo) === 'live' && !notDue(r, { final: true, state: r.state })) {
        run = write({ kind: 'run', request: r.id, task: r.task, repo: r.repo, developer: r.forSession || r.session, tester: by, state: r.state, mergeSha: r.mergeSha || null, mode: 'live', started: true, recovered: true });
      }
    }
    if (!run) return { status: 404, body: { ok: false, error: `no tester run for ${request}` } };
    if (!by || by === run.developer) return { status: 403, body: { ok: false, error: 'the verdict comes from the tester, never from the developer session' } };
    if (proof.length < 10) return { status: 400, body: { ok: false, error: 'proof is required (per line: what you ran or looked at, and what it showed)' } };
    if (v === 'reopen' && !line) return { status: 400, body: { ok: false, error: 'reopen names the "Done when" line that is not met (--line <n>)' } };
    // a mistyped number saves no wording, so no --passed could ever close that reopen. A run with no recorded lines checks the form only:
    // refusing there would lose a real failure
    if (v === 'reopen' && !(/^[1-9]\d*$/.test(line) && (!run.lineTexts?.length || Number(line) <= run.lineTexts.length))) return { status: 400, body: { ok: false, error: run.lineTexts?.length ? `--line takes one line number of the brief, 1 to ${run.lineTexts.length}` : '--line takes one line number of the brief (1, 2, ...)' } };
    if (v === 'found-bug' && !bug) return { status: 400, body: { ok: false, error: 'found-bug names the bug id (--bug <id>)' } };
    // deferred when the tester was briefed, or since: it was not asked to test them
    const held = [...(run.deferred || []), ...heldLines(run.lineTexts, deferredOf(run.task))].filter((d, i, a) => a.findIndex((x) => x.line === d.line) === i);
    const waits = v === 'reopen' && held.find((d) => d.line === line);
    if (waits) return { status: 409, body: { ok: false, error: `line ${line} is deferred until ${waits.until}: it cannot be reopened (pass = every other line holds; found-bug for something else)` } };
    const passed = [];
    if (b.passed != null && String(b.passed).trim()) {
      if (v !== 'found-bug') return { status: 400, body: { ok: false, error: '--passed goes with found-bug only (pass already says every line; reopen names the failing one)' } };
      for (const n of new Set(String(b.passed).split(',').map((x) => x.trim()))) {
        const text = /^[1-9]\d*$/.test(n) ? run.lineTexts?.[Number(n) - 1] : null;
        if (!text) return { status: 400, body: { ok: false, error: run.lineTexts?.length ? `--passed takes line numbers of the brief, 1 to ${run.lineTexts.length}, separated by commas` : 'this run has no recorded lines: post without --passed' } };
        passed.push({ line: n, text });
      }
    }
    if (read().some((x) => x.kind === 'verdict' && x.request === request)) return { status: 409, body: { ok: false, error: `${request} already has a tester verdict` } };
    const row = write({ kind: 'verdict', request, task: run.task, developer: run.developer, by, verdict: v, ...(line ? { line: String(line) } : {}), ...(bug ? { bug: String(bug) } : {}), ...(passed.length ? { passed: passed.map((p) => p.line) } : {}), proof: proof.slice(0, 2000), mode: run.mode });
    // on a task with deferrals a pass names what it covered and what it left out (tasks.js openReopen / dueDeferrals)
    const scope = v === 'pass' && everDeferred(run.task) ? { covered: (run.lineTexts || []).map((text, i) => ({ line: String(i + 1), text })).filter((c) => !held.some((d) => d.line === c.line)),
      ...(held.length ? { deferred: held.map(({ line: n, text }) => ({ line: n, text })) } : {}) } : {};
    record(run.task, 'tested', { session: by, request, verdict: v, ...(line ? { line: String(line) } : {}), ...(bug ? { bug: String(bug) } : {}), ...(passed.length ? { passed } : {}), ...scope, proof: proof.slice(0, 300) });
    let reopened = null;
    if (v === 'reopen') {
      reopened = reopen(run.task, { session: run.developer, request, cause: 'tester', line, lineText: run.lineTexts?.[Number(line) - 1] || null, detail: `Done when line ${line}: ${proof}` });
      if (reopened) {
        try { await sendToSession(run.developer, `Task ${run.task} is reopened by its tester (${by}) after integration ${request}: "Done when" line ${line} is not met on live dev.\nProof: ${proof.slice(0, 1200)}\nFix it on a new branch and integrate request it; your done line is refused while the reopen is open.`); }
        catch (e) { log.error?.('[tester] wake', e.message); }
      }
    }
    return { status: 200, body: { ok: true, verdict: row, reopened: !!reopened } };
  }

  // POST /api/tester/defer (the server lets only the manager agent or the owner in) -> { status, body }. The line is named by a tester
  // run's request and its number there. `session` is where the command ran: the task's developer and testers are refused.
  function defer(b = {}) {
    const bad = (error, status = 400) => ({ status, body: { ok: false, error } });
    const run = runOf(String(b.request || ''));
    if (!run) return bad(`no tester run for ${b.request}`, 404);
    const from = String(b.session || '');
    if (from === run.developer || from.startsWith(TESTER_PREFIX)) return bad('the developer and testers cannot defer a line', 403);
    const line = String(b.line ?? '').trim(), lineText = /^[1-9]\d*$/.test(line) ? run.lineTexts?.[Number(line) - 1] : null;
    if (!lineText) return bad(`line takes a line number of that run, 1 to ${run.lineTexts?.length || 0}`);
    const until = b.clear === true ? null : String(b.until || '');
    const why = oneLine(b.why);
    if (until !== null) {
      const t = /^\d{4}-\d{2}-\d{2}$/.test(until) ? Date.parse(`${until}T00:00:00Z`) : NaN;
      if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== until) return bad('until is a date, YYYY-MM-DD (or clear)');
      const today = deferDay(now());
      if (until <= today || t - Date.parse(`${today}T00:00:00Z`) > DEFER_MAX_DAYS * 86400000) return bad(`until is after today and at most ${DEFER_MAX_DAYS} days away`);
      if (why.length < 10) return bad('why is required: what the line waits for');
    }
    const row = record(run.task, 'deferred', { line, lineText, until, request: run.request, by: String(b.by || ''), ...(why ? { why: why.slice(0, 300) } : {}) });
    if (!row) return bad('the deferral could not be recorded', 500);
    return { status: 200, body: { ok: true, task: run.task, line, until } };
  }

  // a done line of a tester this worker started -> testerDone(); null for any other session. `entry` is the session's stored goal: one with
  // `since` is a later round of its own (approved suggestions), judged by its own lines like any session.
  function doneOf(name, text, entry = null) {
    if (!String(name || '').startsWith(TESTER_PREFIX) || entry?.since) return null;
    const rows = read(), run = rows.filter((x) => x.kind === 'run' && x.tester === name && x.mode === 'live').at(-1);
    if (!run) return null;
    return testerDone(text, { request: run.request, verdict: rows.find((x) => x.kind === 'verdict' && x.request === run.request && x.by === name)?.verdict || null });
  }

  return { file, read, onLane, onDue, verdict, defer, runOf, doneOf };
}
