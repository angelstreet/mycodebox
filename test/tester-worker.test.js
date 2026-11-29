// Stage 5 tester (tester-worker.js, owner 2026-11-29): due only on a final deployed / merged-without-deploy request of a task; dry writes
// a row and starts nothing; live starts one tester (never the developer); a reopen verdict with proof reopens the task with its developer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTesterWorker, notDue, testerBrief, testerName } from '../tester-worker.js';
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
  assert.match(notDue(req({ session: 'tester-abc' }), FINAL), /is a tester/);
  assert.match(notDue(req({ state: 'returned_after_deploy' }), FINAL), /state/);
});

test('brief: names the tester role, every Done-when line and the three verdict commands', () => {
  const b = testerBrief(req(), { goal: 'G', parts: ['one', 'two'] });
  assert.match(b, /TESTER of task T-261129-abc123, not its developer \(dev-1\)/);
  assert.match(b, /1\. one\n2\. two/);
  for (const v of ['pass', 'reopen', 'found-bug']) assert.match(b, new RegExp(`--verdict ${v}`));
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
