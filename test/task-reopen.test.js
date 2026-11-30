// Harness v2 step 3: a failed post-deploy check reopens the task once, and the goal gate takes no done line until a later deploy is proven.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTasks } from '../tasks.js';
import { integrationText } from '../integration-notify.js';
import { createGoalGate, reopenedMessage } from '../goal-check.js';
import { tmp } from './helpers-tmp.js';

const T = 'T-261129-0a0b0c';

test('reopen: recorded once per task + request + cause; a later proven deploy closes it', () => {
  const t = createTasks({ stateDir: tmp('tasks-reopen-') });
  const r1 = { id: 'int-1', task: T, session: 's1', repo: 'virtualpytest', branch: 'b' };
  t.lane({ ...r1, state: 'deploy_failed', reason: 'live version check' }, { kind: 'state', state: 'deploy_failed', final: true });
  const first = t.reopen(T, { session: 's1', request: 'int-1', cause: 'deploy_failed', detail: 'pi1 runs the old commit' });
  assert.equal(first.kind, 'reopened');
  assert.equal(t.reopen(T, { session: 's1', request: 'int-1', cause: 'deploy_failed' }), null, 'the same failure never wakes twice');
  // a fresh process (the server restarted) reads the file: still once
  assert.equal(createTasks({ stateDir: t.file.replace(/\/tasks\.jsonl$/, '') }).reopen(T, { request: 'int-1', cause: 'deploy_failed' }), null);
  assert.equal(t.openReopen(T).request, 'int-1');
  assert.equal(t.summary(T).reopened, 1);
  // the same request deployed again (a coalesced retry) does not close it; a new request deployed with no mismatch does
  t.lane({ ...r1, state: 'deployed' }, { kind: 'state', state: 'deployed', final: true });
  assert.ok(t.openReopen(T));
  t.lane({ ...r1, id: 'int-2', state: 'deployed', deployed: { id: 'd2', sha: 'a'.repeat(40), live: { verdict: 'match', match: [{ host: 'pi1', service: 'vpt-host' }], mismatch: [], unknown: [] } } }, { kind: 'state', state: 'deployed', final: true });
  assert.equal(t.openReopen(T), null);
  // a self-deploy not live reopens again under its own request; a live match closes it
  assert.ok(t.reopen(T, { request: 'int-3', cause: 'not_live' }));
  t.live({ id: 'int-4', task: T, repo: 'mycodebox' }, { verdict: 'match', running: 'a'.repeat(40) });
  assert.equal(t.openReopen(T), null);
  assert.equal(t.reopen('not-a-task', { cause: 'x' }), null);
});

test('goal gate: a done line on a reopened task is sent back once per line, with the cause', async () => {
  const t = createTasks({ stateDir: tmp('tasks-reopen-') });
  const ro = t.reopen(T, { session: 's1', request: 'int-1', cause: 'deploy_failed', detail: 'pi1 runs bbbbbbbbbbbb' });
  const gate = createGoalGate({ stateDir: tmp('tasks-reopen-'), goalOf: async () => 'fix it', reopenedOf: (n) => (n === 's1' ? t.openReopen(T) : null) });
  const s = { name: 's1', text: 'fixed\nSTATUS: done — fixed · goal: achieved' };
  const d = await gate.evaluate(s);
  assert.equal(d.kind, 'task-reopened'); assert.equal(d.bounce, true);
  assert.equal(d.message, reopenedMessage(ro));
  assert.match(d.message, /deploy_failed \(pi1 runs bbbbbbbbbbbb\), request int-1/);
  assert.ok(d.message.includes(`\`cbsession -R ${T}\``), d.message);
  await gate.sent('s1', d);
  assert.equal(await gate.evaluate(s), null, 'the same done line is not sent back twice');
  // a new done line after the fix is proven: the usual goal question again
  t.lane({ id: 'int-2', task: T, session: 's1', repo: 'r', branch: 'b', deployed: { id: 'd', sha: 'c'.repeat(40) } }, { kind: 'state', state: 'deployed', final: true });
  const next = await gate.evaluate({ name: 's1', text: 'fixed again\nSTATUS: done — fixed and live · goal: achieved' });
  assert.notEqual(next?.kind, 'task-reopened');
});

test('a tester reopen is closed by a tester pass only, not by a later deploy or a live match', () => {
  const t = createTasks({ stateDir: tmp('tasks-reopen-tester-') });
  const r1 = { id: 'int-1', task: T, session: 's1', repo: 'mycodebox', branch: 'b' };
  assert.ok(t.reopen(T, { session: 's1', request: 'int-1', cause: 'tester', detail: 'line 3 not met' }));
  t.lane({ ...r1, id: 'int-2', state: 'deployed' }, { kind: 'state', state: 'deployed', final: true });
  t.live({ id: 'int-2', task: T, repo: 'mycodebox' }, { verdict: 'match', running: 'a'.repeat(40) });
  assert.equal(t.openReopen(T).cause, 'tester');
  t.record(T, 'tested', { session: 'tester-x', request: 'int-2', verdict: 'reopen', line: '3' });
  assert.ok(t.openReopen(T));
  t.record(T, 'tested', { session: 'tester-y', request: 'int-2', verdict: 'pass' });
  assert.equal(t.openReopen(T), null);
});

test('the lane notices that reopen a task carry the ready `cbsession -R`; the others and a request with no task do not', () => {
  const r = (state, task = T) => ({ id: 'int-1', task, repo: 'r', branch: 'b', target: 'main', mergeSha: 'a'.repeat(40), state, reason: 'x' });
  for (const state of ['deploy_failed', 'returned_after_deploy']) {
    assert.ok(integrationText(r(state)).split('\n')[0].includes(`\`cbsession -R ${T}\``), state);
    assert.doesNotMatch(integrationText(r(state, null)), /cbsession/);
  }
  for (const state of ['merged', 'deployed', 'returned', 'merged_ci_red']) assert.doesNotMatch(integrationText(r(state)) || '', /cbsession/, state);
});
