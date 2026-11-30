// Stage 5 tester (tester-worker.js, owner 2026-11-29): due only on a final deployed / merged-without-deploy request of a task; dry writes
// a row and starts nothing; live starts one tester (never the developer); a reopen verdict with proof reopens the task with its developer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTesterWorker, notDue, testerBrief, testerName, testerDoneMessage, NOTE_MAX, PROOF_MAX, earlierVerdicts, EARLIER_MAX } from '../tester-worker.js';
import { reflectionEligible, taskPartsOf } from '../goal-check.js';
import { createDoneCheck } from '../done-check.js';
import { createTasks } from '../tasks.js';
import { tmp } from './helpers-tmp.js';

const TASK = 'T-261129-abc123';
const req = (x = {}) => ({ id: 'int-1a2290000000abcde', repo: 'mycodebox', branch: 'feat/x', state: 'deployed', deployScope: 'server', task: TASK, session: 'dev-1', mergeSha: 'a'.repeat(40), ...x });
const FINAL = { final: true, state: 'deployed' };
const world = (mode = 'dry', extra = {}) => {
  const stateDir = tmp('tester-');
  const tasks = createTasks({ stateDir });
  const started = [], sent = [];
  const w = createTesterWorker({ stateDir, mode: () => mode, dirOf: (repo) => (repo === 'mycodebox' ? '/tmp/checkout' : null),
    goalOf: async () => ({ goal: 'the page shows X', parts: ['the page shows X on live dev', 'npm test passes'] }),
    startSession: async (o) => { started.push(o); }, sendToSession: async (n, t) => { sent.push([n, t]); },
    reopen: (task, o) => tasks.reopen(task, o), record: (task, kind, data) => tasks.record(task, kind, data), ...extra });
  return { w, tasks, started, sent, stateDir };
};

test('due: final deployed, or merged with no deploy; never docs-only, without a task, or for a tester', () => {
  assert.equal(notDue(req(), FINAL), '');
  assert.equal(notDue(req({ state: 'merged', deployScope: null }), FINAL), '');
  assert.match(notDue(req({ state: 'merged' }), FINAL), /state merged/);   // a deploy is still coming
  assert.match(notDue(req(), { final: false }), /not final/);
  assert.match(notDue(req({ docsOnly: true }), FINAL), /docs only/);
  assert.match(notDue(req({ task: null }), FINAL), /no task/);
  assert.match(notDue(req({ session: 'tester-abc' }), FINAL), /is a tester, outside an approved/);
  assert.equal(notDue(req({ session: 'tester-abc' }), FINAL, [{ kind: 'goal', source: 'suggestions', session: 'tester-abc' }]), '');
  assert.match(notDue(req({ state: 'returned_after_deploy' }), FINAL), /state/);
});

test('brief: names the tester role, every Done-when line and the three verdict commands', () => {
  const b = testerBrief(req(), { goal: 'G', parts: ['one', 'two'] });
  assert.match(b, /TESTER of task T-261129-abc123, not its developer \(dev-1\)/);
  assert.match(b, /1\. one\n2\. two/);
  for (const v of ['pass', 'reopen', 'found-bug']) assert.match(b, new RegExp(`--verdict ${v}`));
});

test('brief: a later tester gets the earlier verdicts and notes of the same task, quoted, never those of another task', async () => {
  let parts = ['the page shows X on live dev', 'npm test passes'];
  const { w, started } = world('live', { goalOf: async () => ({ goal: 'the page shows X', parts }) });
  await w.onLane(req(), FINAL);
  assert.doesNotMatch(readFileSync(started[0].promptFile, 'utf8'), /EARLIER TESTERS/);   // the first tester: nothing earlier
  const by = started[0].name;
  await w.verdict({ request: req().id, verdict: 'reopen', line: '1', by, proof: '1. the page shows Y\n2. not run' });
  await w.verdict({ request: req().id, note: 'seen again after a reload', by });
  const other = req({ id: 'int-1a2290000000other', task: 'T-261129-ffffff' });
  await w.onLane(other, FINAL);
  await w.verdict({ request: other.id, verdict: 'pass', by: started[1].name, proof: 'another task entirely, all lines hold' });

  await w.onLane(req({ id: 'int-1a2290000000second' }), FINAL);
  const brief = readFileSync(started[2].promptFile, 'utf8');
  assert.match(brief, new RegExp(`^> \\S+ ${by} on ${req().id} \\(merged a{12}\\): reopen, line 1 not met$`, 'm'));
  assert.match(brief, /^> {3}proof: 1\. the page shows Y 2\. not run$/m);   // one line: it cannot start a list item
  assert.match(brief, /^> {3}note \S+: seen again after a reload$/m);
  assert.match(brief, /It is not your proof/);
  assert.doesNotMatch(brief, /another task entirely|its line numbers meant/);
  assert.deepEqual(taskPartsOf(brief), parts);   // the tester's own lines are unchanged

  parts = ['a new line'];   // a later round numbers other lines: the old wording is given
  await w.onLane(req({ id: 'int-1a2290000000third' }), FINAL);
  assert.match(readFileSync(started[3].promptFile, 'utf8'), /its line numbers meant: \(1\) the page shows X on live dev \(2\) npm test passes/);
});

test('brief: only the newest earlier verdicts are quoted, long proof is marked cut, and no quoted line becomes a "Done when" item', () => {
  const rows = Array.from({ length: EARLIER_MAX + 2 }, (_, i) => ({ kind: 'verdict', task: TASK, request: `int-${i}`, by: `tester-${i}`, verdict: 'pass', proof: 'x'.repeat(1990) }));
  const brief = testerBrief(req(), { goal: '', parts: [], earlier: earlierVerdicts(rows, TASK, { except: 'int-0' }) });
  assert.match(brief, /1 older not shown/);
  assert.doesNotMatch(brief, /tester-1 on/);
  assert.match(brief, new RegExp(`tester-${EARLIER_MAX + 1} on int-${EARLIER_MAX + 1}`));
  assert.ok(brief.length < 14000, String(brief.length));
  assert.ok(taskPartsOf(brief).every((p) => !p.startsWith('>') && !p.includes('xxx')));
});

test('dry: one row per request, nothing started; a repo without a dir is skipped with a reason', async () => {
  const { w, started } = world('dry');
  await w.onLane(req(), FINAL); await w.onLane(req(), FINAL);
  await w.onLane(req({ id: 'int-other', repo: 'virtualpytest' }), FINAL);
  const rows = w.read();
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].mode, rows[0].started, rows[0].parts, rows[0].wouldStart.name], ['dry', false, 2, testerName(req())]);
  assert.match(rows[1].skipped, /no testerWorker.dirs entry for virtualpytest/);
  assert.equal(started.length, 0);
});

test('live: starts the tester with the brief; a pass with proof records `tested` and clears an open reopen', async () => {
  const { w, tasks, started } = world('live');
  await w.onLane(req(), FINAL);
  assert.equal(started.length, 1);
  assert.equal(started[0].name, testerName(req()));
  assert.match(readFileSync(started[0].promptFile, 'utf8'), /1\. the page shows X on live dev/);
  tasks.reopen(TASK, { session: 'dev-1', request: 'int-earlier', cause: 'deploy_failed' });
  assert.ok(tasks.openReopen(TASK));
  const r = await w.verdict({ request: req().id, verdict: 'pass', by: started[0].name, proof: '1. screenshot /tmp/x.png shows X 2. npm test 12/12' });
  assert.equal(r.status, 200);
  assert.equal(tasks.summary(TASK).tested.verdict, 'pass');
  assert.equal(tasks.openReopen(TASK), null);
});

test('verdict: refused from the developer, without proof, reopen without a line, twice, or for an unknown request', async () => {
  const { w } = world('live');
  await w.onLane(req(), FINAL);
  const id = req().id, by = testerName(req()), proof = 'curl -s /api/x -> 500 Internal';
  assert.equal((await w.verdict({ request: id, verdict: 'pass', by: 'dev-1', proof })).status, 403);
  assert.equal((await w.verdict({ request: id, verdict: 'pass', by, proof: 'ok' })).status, 400);
  assert.equal((await w.verdict({ request: id, verdict: 'reopen', by, proof })).status, 400);
  assert.equal((await w.verdict({ request: id, verdict: 'maybe', by, proof })).status, 400);
  assert.equal((await w.verdict({ request: 'int-none', verdict: 'pass', by, proof })).status, 404);
  assert.equal((await w.verdict({ request: id, verdict: 'found-bug', bug: 'bug-1', by, proof })).status, 200);
  assert.equal((await w.verdict({ request: id, verdict: 'pass', by, proof })).status, 409);
});

test('reopen: the task is reopened with its developer (cause tester), the developer is woken once, and its done is held', async () => {
  const { w, tasks, sent } = world('live');
  await w.onLane(req(), FINAL);
  const r = await w.verdict({ request: req().id, verdict: 'reopen', line: 1, by: testerName(req()), proof: 'headless run: /tmp/shot.png shows no X' });
  assert.equal(r.status, 200); assert.equal(r.body.reopened, true);
  const open = tasks.openReopen(TASK);
  assert.deepEqual([open.cause, open.session, open.request], ['tester', 'dev-1', req().id]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 'dev-1');
  assert.match(sent[0][1], /reopened by its tester .* line 1 is not met/);
  assert.ok(sent[0][1].includes(`\`cbsession -R ${TASK}\``), sent[0][1]);
});

test('mode per repo: the worker asks the mode with the request repo (liveRepos keeps the others dry)', async () => {
  const asked = [];
  const { w, started } = world('dry', { mode: (repo) => { asked.push(repo); return repo === 'mycodebox' ? 'live' : 'dry'; },
    dirOf: () => '/tmp/checkout' });
  await w.onLane(req(), FINAL);
  await w.onLane(req({ id: 'int-vpt', repo: 'virtualpytest' }), FINAL);
  assert.deepEqual(asked, ['mycodebox', 'virtualpytest']);
  assert.equal(started.length, 1);
  assert.deepEqual([w.runOf(req().id).mode, w.runOf('int-vpt').mode], ['live', 'dry']);
});

test('restart while the tester starts: the run row is already written; a row lost before the fix is rebuilt from the lane request (bug-f5c9906e)', async () => {
  // the server dies inside startSession: the row is there and the verdict is taken
  const cut = world('live', { startSession: () => new Promise(() => {}) });
  cut.w.onLane(req(), FINAL);
  await new Promise((r) => setImmediate(r));
  assert.equal(cut.w.runOf(req().id).starting, true);
  assert.equal((await cut.w.verdict({ request: req().id, verdict: 'pass', by: testerName(req()), proof: '1. checked on live dev: ok' })).status, 200);
  // no row at all: rebuilt only for the tester of a due request, from the lane's record
  const lost = world('live', { requestOf: (id) => (id === req().id ? req() : null) });
  const proof = 'line 3: lane-time n=6 of 20';
  assert.equal((await lost.w.verdict({ request: req().id, verdict: 'reopen', line: 3, by: 'tester-other', proof })).status, 404);
  assert.equal((await lost.w.verdict({ request: 'int-none', verdict: 'pass', by: testerName(req()), proof })).status, 404);
  const ok = await lost.w.verdict({ request: req().id, verdict: 'reopen', line: 3, by: testerName(req()), proof });
  assert.equal(ok.status, 200); assert.equal(ok.body.reopened, true);
  assert.equal(lost.w.runOf(req().id).recovered, true);
  assert.equal(lost.tasks.openReopen(TASK).cause, 'tester');
  // a dry repo never rebuilds a row
  const dry = world('dry', { requestOf: () => req() });
  assert.equal((await dry.w.verdict({ request: req().id, verdict: 'pass', by: testerName(req()), proof })).status, 404);
});

// bug-ff51720d: the tester's done is judged by its recorded verdict, never by the tested task's "Done when" lines it quotes.
const REOPEN_DONE = (name) => `Line 2 fails on narrow phones.\nVerification:\n1. pass — ran it\n2. fail — the count is cut off\n${name}`;

test('done: a tester with a recorded reopen ends done; without a verdict, or naming another one, it is pushed; other sessions as before', async () => {
  const { w } = world('live');
  await w.onLane(req(), FINAL);
  const name = testerName(req()), text = REOPEN_DONE(`STATUS: done — tester verdict reopen for ${req().id}`);
  const before = w.doneOf(name, text, {});
  assert.equal(before.ok, false);
  assert.match(testerDoneMessage(before), /no tester verdict is recorded.*scripts\/tester-verdict/);
  await w.verdict({ request: req().id, verdict: 'reopen', line: 2, proof: 'the count is cut off at 360 px', by: name });
  assert.equal(w.doneOf(name, text, {}).ok, true);
  const wrong = w.doneOf(name, 'STATUS: done — tester verdict pass for it', {});
  assert.equal(wrong.ok, false);
  assert.match(testerDoneMessage(wrong), /does not name the recorded verdict \(reopen\)/);
  assert.equal(w.doneOf(name, 'STATUS: blocked: line 2', {}), null);
  assert.equal(w.doneOf('dev-1', text, {}), null);
  assert.equal(w.doneOf('tester-unknown', text, {}), null);
  assert.equal(w.doneOf(name, text, { since: '2026-11-30T00:00:00Z' }), null, 'an approved-suggestions round is judged by its own lines');

  const parts = ['it works on live dev', 'phones show the count'];
  const failed = 'Verification:\n1. pass — ran it\n2. fail — cut off\nSTATUS: done — tester verdict reopen: the goal was not achieved on phones';
  assert.equal(reflectionEligible(failed, { parts }), false, 'any other session');
  assert.equal(reflectionEligible(failed, { parts, tester: w.doneOf(name, failed, {}) }), true);
  assert.equal(reflectionEligible(failed, { parts, tester: { ok: false } }), false);
});

test('done check: the tester\'s reopen done is sent nothing about the task lines; with no verdict it is told to post one', async () => {
  const { w, stateDir } = world('live');
  await w.onLane(req(), FINAL);
  const name = testerName(req()), entry = { goal: 'g', parts: ['it works on live dev', 'phones show the count'] };
  const text = REOPEN_DONE(`STATUS: done — tester verdict reopen for ${req().id} · closing review: docs none needed · leftovers none · unverified none · bugs: none`);
  const run = async (dir, tester) => {
    const sent = [], list = async () => [{ name, cwd: '/w/t', text }];
    const d = createDoneCheck({ stateDir: dir, git: async () => '', listDone: list, listSessions: list, mode: () => 'live', log: { error() {} },
      pressure: () => ({ loadPerCore: 0.2, ramAvailPct: 60 }), goalEntryOf: () => entry, goalOf: async () => 'g', send: async (n, t) => { sent.push(t); }, record: async () => {},
      ...(tester ? { testerDoneOf: (n, t) => w.doneOf(n, t, entry) } : {}) });
    await d.tick();
    return sent.join('\n');
  };
  assert.match(await run(tmp('dc-'), false), /Verification/, 'the old behaviour: the task lines are taken as the tester\'s own');
  assert.match(await run(tmp('dc-'), true), /you are the tester of .* no tester verdict is recorded/);
  await w.verdict({ request: req().id, verdict: 'reopen', line: 2, proof: 'the count is cut off at 360 px', by: name });
  assert.doesNotMatch(await run(tmp('dc-'), true), /Verification|tester of|goal was not/);
});

// Suggestion 8 (2026-11-30): a tester that passes the reopened line and reports another bug (found-bug) left the reopen open for good.
test('found-bug closes an earlier tester reopen only for a line it records as passed: same number and wording', async () => {
  const proof = '1. ran it on live dev; 2. ran it on live dev', second = req({ id: 'int-1a2290000000fffff' });
  const round = async (passed, parts) => {
    let lines = ['the page shows X on live dev', 'npm test passes'];
    const x = world('live', { goalOf: async () => ({ goal: 'the page shows X', parts: lines }) });
    await x.w.onLane(req(), FINAL);
    await x.w.verdict({ request: req().id, verdict: 'reopen', line: 2, proof, by: testerName(req()) });
    if (parts) lines = parts;
    await x.w.onLane(second, FINAL);
    const r = await x.w.verdict({ request: second.id, verdict: 'found-bug', bug: 'bug-1', proof, by: testerName(second), ...(passed ? { passed } : {}) });
    return { ...x, r, open: x.tasks.openReopen(TASK) };
  };
  assert.ok((await round(null)).open, 'a plain found-bug closes nothing');
  assert.ok((await round('1')).open, 'another line passed');
  assert.ok((await round('1,2', ['the page shows X on live dev', 'a later round\'s own second line'])).open, 'same number, other wording');
  const ok = await round('1, 2');
  assert.equal(ok.r.status, 200); assert.equal(ok.open, null);
  assert.deepEqual(ok.w.read().at(-1).passed, ['1', '2']);
  for (const bad of ['3', '0', 'two', '2,']) {
    const x = await round(bad);
    assert.equal(x.r.status, 400, bad); assert.match(x.r.body.error, /line numbers of the brief, 1 to 2/); assert.ok(x.open);
  }
  const x = world('live');
  await x.w.onLane(req(), FINAL);
  const wrong = await x.w.verdict({ request: req().id, verdict: 'reopen', line: 2, passed: '1', proof, by: testerName(req()) });
  assert.equal(wrong.status, 400); assert.match(wrong.body.error, /found-bug only/);
});

test('reopen takes only a line number of the brief; a run with no recorded lines checks the form only', async () => {
  const proof = '2. ran it on live dev: fails';
  const x = world('live');
  await x.w.onLane(req(), FINAL);
  const post = (line) => x.w.verdict({ request: req().id, verdict: 'reopen', line, proof, by: testerName(req()) });
  for (const bad of ['3', '0', '02', '2.', '1,2', 'two']) {
    const r = await post(bad);
    assert.equal(r.status, 400, bad); assert.match(r.body.error, /line number of the brief, 1 to 2/);
  }
  assert.equal(x.tasks.openReopen(TASK), null); assert.equal(x.sent.length, 0); assert.equal(x.w.read().filter((r) => r.kind === 'verdict').length, 0);
  assert.equal((await post(' 2 ')).status, 200);
  assert.equal(x.tasks.openReopen(TASK).line, '2'); assert.equal(x.tasks.openReopen(TASK).lineText, 'npm test passes');
  const none = world('live', { goalOf: async () => ({ goal: '', parts: [] }) });
  await none.w.onLane(req(), FINAL);
  const bad = await none.w.verdict({ request: req().id, verdict: 'reopen', line: 'two', proof, by: testerName(req()) });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /1, 2, \.\.\./);
  assert.equal((await none.w.verdict({ request: req().id, verdict: 'reopen', line: 4, proof, by: testerName(req()) })).status, 200);
});

test('passing one reopened line leaves another line\'s tester reopen open; a good deploy still closes no tester reopen', () => {
  const t = createTasks({ stateDir: tmp('tasks-passed-') });
  t.reopen(TASK, { request: 'int-1', cause: 'tester', line: '1', lineText: 'one' });
  t.reopen(TASK, { request: 'int-2', cause: 'tester', line: '2', lineText: 'two' });
  t.record(TASK, 'tested', { request: 'int-3', verdict: 'found-bug', passed: [{ line: '2', text: 'two' }] });
  assert.equal(t.openReopen(TASK).line, '1');
  t.reopen(TASK, { request: 'int-4', cause: 'live-mismatch' });
  t.record(TASK, 'live', { request: 'int-4', verdict: 'match' });
  assert.equal(t.openReopen(TASK).line, '1', 'the deploy closed its own reopen only');
  t.record(TASK, 'tested', { request: 'int-5', verdict: 'found-bug', passed: [{ line: '1', text: 'one' }] });
  assert.equal(t.openReopen(TASK), null);
});

test('the brief tells the tester how to add a note', () => {
  assert.match(testerBrief({ id: 'int-n', task: 'T-261130-aaaaaa', session: 'dev' }), /tester-verdict --request int-n --note /);
});

test('a note: from the verdict\'s sender only, dated, and it changes nothing', async () => {
  const dir = tmp('tester-note-');
  const events = [];
  const w = createTesterWorker({ stateDir: dir, mode: () => 'dry', record: (...a) => events.push(a) });
  mkdirSync(join(dir, 'tester'), { recursive: true });
  writeFileSync(w.file, JSON.stringify({ kind: 'run', request: 'int-n', task: 'T-261130-aaaaaa', developer: 'dev', tester: 'tester-n' }) + '\n');
  const note = (extra) => w.verdict({ request: 'int-n', by: 'tester-n', note: 'later check: all 33 present', ...extra });
  assert.equal((await note()).status, 404);   // no verdict yet
  assert.equal((await w.verdict({ request: 'int-n', by: 'tester-n', verdict: 'pass', proof: '1. looked at it, fine' })).status, 200);
  const before = w.read(), recorded = events.length;
  for (const by of ['dev', 'tester-other', '']) assert.equal((await note({ by })).status, 403, by);
  for (const text of ['', '   ', 'x'.repeat(NOTE_MAX + 1)]) assert.equal((await note({ note: text })).status, 400);
  assert.equal((await note({ verdict: 'reopen', line: '1' })).status, 400);
  assert.deepEqual(w.read(), before);
  const r = await note();
  assert.equal(r.status, 200);
  assert.match(r.body.note.at, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(w.read().slice(0, -1), before);
  assert.equal(w.read().at(-1).kind, 'note');
  assert.equal(events.length, recorded);
});

test('proof: over the limit is refused and records nothing; at the limit it is kept and reaches the developer whole', async () => {
  const { w, tasks, sent } = world('live');
  await w.onLane(req(), FINAL);
  const post = (proof) => w.verdict({ request: req().id, verdict: 'reopen', line: 1, by: testerName(req()), proof });
  const long = await post('p'.repeat(PROOF_MAX + 1));
  assert.equal(long.status, 400);
  assert.match(long.body.error, new RegExp(`${PROOF_MAX + 1} characters, the limit is ${PROOF_MAX}: nothing was recorded`));
  assert.equal(w.read().filter((x) => x.kind === 'verdict').length, 0);
  assert.equal(tasks.openReopen(TASK), null);
  assert.equal(sent.length, 0);
  const whole = `${'p'.repeat(PROOF_MAX - 4)}END.`;
  const ok = await post(whole);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.verdict.proof, whole);
  assert.ok(sent[0][1].includes(`Proof: ${whole}\n`));
});

// 2026-11-30: a builder that filed its approved-round code under another session's task got no tester
test('a builder of approved suggestions gets a tester for code filed under another task; a testing round still gets none', async () => {
  let building = false;
  const { w, started } = world('live', { buildingOf: (dev) => building && dev === 'tester-abc' });
  const filed = req({ session: 'tester-abc' });
  assert.equal(await w.onLane(filed, FINAL), null);
  assert.equal(started.length, 0);
  building = true;
  const row = await w.onLane(filed, FINAL);
  assert.deepEqual([row.started, row.developer, row.task], [true, 'tester-abc', TASK]);
  assert.equal(notDue(filed, FINAL, [], true), '');
});

test('judged: a tester-* session with a recorded verdict only tests (no reflection, no build round); before its verdict, or any other name, it is not', async () => {
  const { w, started } = world('live');
  await w.onLane(req(), FINAL);
  const by = started[0].name;
  assert.equal(w.judged(by), false, 'still testing');
  await w.verdict({ request: req().id, verdict: 'pass', by, proof: '1. the page shows X\n2. npm test passes' });
  assert.equal(w.judged(by), true);
  assert.equal(w.judged('tester-close'), false, 'a work session named tester-close is not a tester');
  assert.equal(w.judged('dev-1'), false);
});
