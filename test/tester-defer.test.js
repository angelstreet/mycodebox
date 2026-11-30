// A "Done when" line deferred to a date (tasks.js, tester-worker.js defer): before the date no tester for it and no reopen; from the
// date it counts again, and the daily dated-tasks check names it until a tester has looked at it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTesterWorker, testerName } from '../tester-worker.js';
import { createTasks, dueDeferrals } from '../tasks.js';
import { checkDated } from '../scripts/dated-tasks-check.js';
import { tmp } from './helpers-tmp.js';

const TASK = 'T-261129-abc123';
const LINES = ['the page shows X', 'after a week, count the reminders'];
const req = (n = 1) => ({ id: `int-1a2290000000abcd${n}`, repo: 'mycodebox', branch: 'feat/x', state: 'deployed', deployScope: 'server', task: TASK, session: 'dev-1', mergeSha: 'a'.repeat(40) });
const FINAL = { final: true, state: 'deployed' };
const WHY = 'needs a week of live data';
const proof = '1. checked on live dev: ok';
const world = () => {
  const stateDir = tmp('defer-');
  const clock = { t: Date.parse('2026-11-30T10:00:00Z') };
  const now = () => clock.t;
  const tasks = createTasks({ stateDir, now });
  const started = [];
  const w = createTesterWorker({ stateDir, now, mode: () => 'live', dirOf: () => '/tmp/checkout',
    goalOf: async () => ({ goal: 'G', parts: LINES }), startSession: async (o) => { started.push(o); },
    reopen: (t, o) => tasks.reopen(t, o), record: (t, k, d) => tasks.record(t, k, d),
    deferredOf: (t) => tasks.deferred(t), everDeferred: (t) => tasks.everDeferred(t) });
  const defer = (o = {}) => w.defer({ request: req().id, line: 2, until: '2026-12-06', why: WHY, by: 'manager-agent', ...o });
  const reopen2 = async () => { await w.onLane(req(), FINAL); return w.verdict({ request: req().id, verdict: 'reopen', line: 2, by: testerName(req()), proof }); };
  return { w, tasks, started, clock, defer, reopen2 };
};

test('a deferral suspends the open reopen until its date; clearing it brings the reopen back at once', async () => {
  const { tasks, clock, defer, reopen2 } = world();
  await reopen2();
  assert.ok(tasks.openReopen(TASK));
  assert.equal(defer().status, 200);
  assert.equal(tasks.openReopen(TASK), null);
  clock.t = Date.parse('2026-12-05T22:59:00Z');   // 23:59 in Zurich
  assert.equal(tasks.openReopen(TASK), null);
  clock.t = Date.parse('2026-12-05T23:01:00Z');   // the date, in Zurich
  assert.equal(tasks.openReopen(TASK).line, '2');
  clock.t = Date.parse('2026-11-30T10:00:00Z');
  assert.equal(defer({ clear: true }).status, 200);
  assert.equal(tasks.openReopen(TASK).line, '2');
});

test('before the date the tester is told to skip the line and cannot reopen it; its pass leaves that reopen to be tested later', async () => {
  const { w, tasks, started, clock, defer, reopen2 } = world();
  await reopen2(); defer();
  await w.onLane(req(2), FINAL);
  assert.match(readFileSync(started.at(-1).promptFile, 'utf8'), /2\. \[DEFERRED until 2026-12-06: do not test it, never reopen for it\] after a week/);
  assert.doesNotMatch(readFileSync(started.at(-1).promptFile, 'utf8'), /1\. \[DEFERRED/);
  const by = testerName(req(2));
  const no = await w.verdict({ request: req(2).id, verdict: 'reopen', line: 2, by, proof });
  assert.equal(no.status, 409); assert.match(no.body.error, /deferred until 2026-12-06/);
  assert.equal((await w.verdict({ request: req(2).id, verdict: 'pass', by, proof })).status, 200);
  assert.equal(tasks.openReopen(TASK), null);
  clock.t = Date.parse('2026-12-07T10:00:00Z');
  assert.equal(tasks.openReopen(TASK).line, '2');   // the pass did not cover it
  await w.onLane(req(3), FINAL);
  assert.doesNotMatch(readFileSync(started.at(-1).promptFile, 'utf8'), /DEFERRED/);
  await w.verdict({ request: req(3).id, verdict: 'pass', by: testerName(req(3)), proof });
  assert.equal(tasks.openReopen(TASK), null);
});

test('a line deferred while its tester already works cannot be reopened either', async () => {
  const { w, defer } = world();
  await w.onLane(req(), FINAL);
  defer();
  assert.equal((await w.verdict({ request: req().id, verdict: 'reopen', line: 2, by: testerName(req()), proof })).status, 409);
  assert.equal((await w.verdict({ request: req().id, verdict: 'reopen', line: 1, by: testerName(req()), proof })).status, 200);
});

test('every line deferred: no tester is started and the row says why', async () => {
  const { w, started, defer } = world();
  await w.onLane(req(), FINAL);
  defer(); defer({ line: 1 });
  await w.onLane(req(2), FINAL);
  assert.equal(started.length, 1);
  assert.match(w.runOf(req(2).id).skipped, /every line is deferred \(first due 2026-12-06\)/);
});

test('defer: refused from the developer or a tester, for an unknown run or line, a bad date, or without a reason', async () => {
  const { w, tasks, defer } = world();
  await w.onLane(req(), FINAL);
  assert.equal(defer({ session: 'dev-1' }).status, 403);
  assert.equal(defer({ session: 'tester-abc' }).status, 403);
  assert.equal(defer({ request: 'int-none' }).status, 404);
  for (const o of [{ line: 3 }, { line: 0 }, { until: '2026-11-30' }, { until: '2026-11-01' }, { until: '2027-06-01' }, { until: '2026-12-32' }, { until: 'soon' }, { why: 'later' }]) assert.equal(defer(o).status, 400, JSON.stringify(o));
  assert.deepEqual(tasks.deferred(TASK), []);
  assert.equal(defer({ session: 'manager' }).status, 200);
});

test('a deferral belongs to its wording: a later round\'s line of the same number is not deferred', async () => {
  const { w, tasks, defer } = world();
  await w.onLane(req(), FINAL); defer();
  tasks.reopen(TASK, { session: 'dev-1', request: 'int-round2', cause: 'tester', line: '2', lineText: 'another line two' });
  assert.equal(tasks.openReopen(TASK).lineText, 'another line two');
});

test('from the date a tester is started even without a new deploy, once, with the deferred run\'s own lines', async () => {
  const { w, tasks, started, clock, defer, reopen2 } = world();
  await reopen2(); defer();
  assert.deepEqual(await w.onDue(tasks.read()), []);
  clock.t = Date.parse('2026-12-06T10:00:00Z');
  const [row] = await w.onDue(tasks.read());
  assert.equal(row.request, `${req().id}-due-2026-12-06`);
  assert.equal(row.tester, `${testerName(req())}-due-12-06`);
  assert.deepEqual(row.lineTexts, LINES);
  assert.equal(started.length, 2);
  assert.match(readFileSync(started[1].promptFile, 'utf8'), /2\. after a week, count the reminders/);
  assert.deepEqual(await w.onDue(tasks.read()), []);   // once
  assert.equal(tasks.openReopen(TASK).line, '2');
  assert.equal((await w.verdict({ request: row.request, verdict: 'pass', by: row.tester, proof })).status, 200);
  assert.equal(tasks.openReopen(TASK), null);
  assert.deepEqual(await w.onDue(tasks.read()), []);
});

test('a deploy since the date already started a tester: no dated one', async () => {
  const { w, tasks, started, clock, defer } = world();
  await w.onLane(req(), FINAL); defer();
  clock.t = Date.parse('2026-12-07T10:00:00Z');
  await w.onLane(req(2), FINAL);
  assert.deepEqual(await w.onDue(tasks.read()), []);
  assert.equal(started.length, 2);
});

test('daily check: a deferred line is a finding from its date until a tester looked at it', async () => {
  const { w, tasks, clock, defer } = world();
  await w.onLane(req(), FINAL); defer();
  assert.equal(checkDated({ events: tasks.read(), today: '2026-12-05' }).findings.length, 0);
  const due = checkDated({ events: tasks.read(), today: '2026-12-06' }).findings;
  assert.deepEqual(due.map((f) => f.key), [`dated:deferred:${TASK}:2`]);
  assert.match(due[0].body, /scripts\/tester-defer --request int-1a2290000000abcd1 --line 2 --clear/);
  // a pass given while it was still deferred does not settle it
  await w.verdict({ request: req().id, verdict: 'pass', by: testerName(req()), proof });
  assert.equal(dueDeferrals(tasks.read(), '2026-12-06').length, 1);
  clock.t = Date.parse('2026-12-06T10:00:00Z');
  await w.onLane(req(2), FINAL);
  await w.verdict({ request: req(2).id, verdict: 'pass', by: testerName(req(2)), proof });
  assert.deepEqual(dueDeferrals(tasks.read(), '2026-12-06'), []);
});
