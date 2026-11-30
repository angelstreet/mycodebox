import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTasks, newTaskId, isTaskId, summarize } from '../tasks.js';
import { createGoalStore } from '../goal-check.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'tasks-'));
const NOW = Date.parse('2026-11-29T12:00:00Z');

test('newTaskId: dated, short, valid', () => {
  const id = newTaskId(NOW, () => 'a1b2c3');
  assert.equal(id, 'T-261129-a1b2c3');
  assert.ok(isTaskId(id));
  assert.ok(!isTaskId('T-1-x') && !isTaskId(null));
});

test('goal store: a new goal gets a task id, the same goal keeps it, another goal is another task', () => {
  const dir = tmp(); let n = 0; const told = [];
  const g = createGoalStore({ stateDir: dir, now: () => NOW, newTask: () => `T-261129-00000${++n}`, onTask: (name, e) => told.push([name, e.task]) });
  const a = g.capture('s1', 'Goal: fix the tile\nDone when:\n1. it plays', 'cbsession');
  assert.equal(a.task, 'T-261129-000001');
  assert.equal(g.capture('s1', 'Goal: fix the tile', 'history').task, 'T-261129-000001');   // stored entry kept
  g.forget('s1');
  assert.equal(g.capture('s1', 'Goal: other work', 'cbsession').task, 'T-261129-000002');
  assert.deepEqual(told, [['s1', 'T-261129-000001'], ['s1', 'T-261129-000002']]);
  assert.equal(g.taskOf('nobody'), null);
});

test('goal store: taskOf gives an id to a goal from before task ids; switched off gives none', () => {
  const dir = tmp(); let on = false;
  const g = createGoalStore({ stateDir: dir, now: () => NOW, newTask: () => 'T-261129-abcdef', taskIds: () => on });
  g.capture('old', 'Goal: a goal from before');
  assert.equal(g.get('old').task, undefined);
  assert.equal(g.taskOf('old'), null);
  on = true;
  assert.equal(g.taskOf('old'), 'T-261129-abcdef');
  assert.equal(JSON.parse(readFileSync(join(dir, 'goals.json'), 'utf8')).old.task, 'T-261129-abcdef');
});

test('tasks: lane events, deploy version and the done line join under one id; a done line is kept once', () => {
  const dir = tmp(); const t = createTasks({ stateDir: dir, now: () => NOW });
  const id = 'T-261129-aaaaaa';
  t.record(id, 'goal', { session: 's1', goal: 'fix it' });
  const r = { id: 'int-1', task: id, session: 's1', repo: 'virtualpytest', branch: 'fix/x', deployScope: 'server' };
  t.lane(r, { kind: 'queued', state: 'queued' });
  t.lane({ ...r, mergeSha: 'abc123' }, { kind: 'state', state: 'merged' });
  t.lane({ ...r, mergeSha: 'abc123', deployed: { id: 'd1', version: 'main-1' } }, { kind: 'final', state: 'deployed', final: true });
  t.lane({ id: 'int-2', session: 's1' }, { state: 'queued' });   // no task: not recorded
  assert.ok(t.done(id, { session: 's1', line: 'STATUS: done — x', kind: 'done' }));
  assert.equal(t.done(id, { session: 's1', line: 'STATUS: done — x', kind: 'done' }), null);
  assert.equal(createTasks({ stateDir: dir }).done(id, { session: 's1', line: 'STATUS: done — x', kind: 'done' }), null);   // after a restart too
  const s = t.summary(id);
  assert.equal(s.session, 's1');
  assert.deepEqual(s.requests, ['int-1']);
  assert.deepEqual(s.merged.map((m) => m.sha), ['abc123']);
  assert.deepEqual(s.deployed, [{ request: 'int-1', deploy: 'd1', version: 'main-1', at: new Date(NOW).toISOString() }]);
  assert.equal(s.done.line, 'STATUS: done — x');
  assert.equal(s.events, 5);
});

test('summarize: other tasks are ignored', () => {
  assert.equal(summarize('T-261129-bbbbbb', [{ task: 'T-261129-cccccc', kind: 'goal' }]).events, 0);
});

test('goal gate: a done line is handed to onDone (the task record), a working turn is not', async () => {
  const { createGoalGate } = await import('../goal-check.js');
  const seen = [];
  const gate = createGoalGate({ stateDir: tmp(), goalOf: async () => 'fix it', onDone: (name, ls) => seen.push([name, ls.kind, ls.line]), now: () => NOW });
  await gate.evaluate({ name: 's1', text: 'work\nSTATUS: done — fixed · goal: achieved' });
  await gate.evaluate({ name: 's2', text: 'still going\nSTATUS: running: job 1' });
  assert.deepEqual(seen.map((x) => x.slice(0, 2)), [['s1', 'done']]);
  assert.match(seen[0][2], /STATUS: done/);
});

test('closeReopen: a deploy never clears a tester reopen; the owner or manager closes it with evidence, one line or all (2026-11-30)', () => {
  let t0 = NOW; const tasks = createTasks({ stateDir: tmp(), now: () => (t0 += 1000) });
  const T = 'T-261130-aaaaaa';
  tasks.reopen(T, { session: 'dev', request: 'int-1', cause: 'tester', line: '1', lineText: 'one' });
  tasks.reopen(T, { session: 'dev', request: 'int-2', cause: 'tester', line: '2', lineText: 'two' });
  tasks.lane({ task: T, id: 'int-3', repo: 'mycodebox', session: 'dev' }, { state: 'deployed' });
  assert.equal(tasks.openReopens(T).length, 2, 'a deploy alone leaves both open');
  assert.equal(tasks.closeReopen(T, { by: 'manager-agent', evidence: 'short' }), null, 'no evidence, no close');
  const e = tasks.closeReopen(T, { by: 'manager-agent', evidence: 'npm test green after int-3; line 1 checked on live', line: '1' });
  assert.deepEqual(e.closes, ['int-1']);
  assert.deepEqual(tasks.openReopens(T).map((o) => o.line), ['2'], 'line 2 stays open');
  assert.equal(tasks.closeReopen(T, { by: 'owner', evidence: 'checked line 2 on the live dashboard, screenshot x.png' }).closes.length, 1);
  assert.equal(tasks.openReopens(T).length, 0);
  assert.equal(tasks.closeReopen(T, { by: 'owner', evidence: 'nothing is open any more on this task' }), null, 'nothing open: null');
  tasks.reopen(T, { session: 'dev', request: 'int-4', cause: 'tester', line: '1', lineText: 'one' });
  assert.equal(tasks.openReopens(T).length, 1, 'a later reopen is not covered by an earlier close');
});
