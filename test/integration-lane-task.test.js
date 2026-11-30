// Harness v2 step 1: a lane request carries the task id of its session (tasks.js), or the one `--task` names, and returns it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationLane } from '../integration-lane.js';
import { createTasks } from '../tasks.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const mk = (w, taskOf) => createIntegrationLane({ stateDir: tmp('lane-task-'), config: { repos: { 'env-a': w.cfg({ settleMs: 5000 }) } },
  taskOf, settleQuietMs: 0, pollMs: 5, sleep: () => new Promise((r) => setTimeout(r, 1)) });

test('the session task is stamped on the request; --task wins; a bad id or no task leaves none', () => {
  const w = makeWorld(); w.branch('feat', { 'a.js': '1\n' }); w.branch('two', { 'b.js': '1\n' }); w.branch('three', { 'c.js': '1\n' });
  const lane = mk(w, (s) => (s === 's1' ? 'T-261129-aaaaaa' : null));
  const a = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 's1' });
  assert.equal(a.task, 'T-261129-aaaaaa');
  assert.equal(lane.get(a.id).task, 'T-261129-aaaaaa');
  const b = lane.enqueue({ repo: 'env-a', branch: 'two', session: 'mac:x', task: 'T-261129-bbbbbb' });
  assert.equal(lane.get(b.id).task, 'T-261129-bbbbbb');
  const c = lane.enqueue({ repo: 'env-a', branch: 'three', session: 's2', task: 'not-a-task' });
  assert.equal(c.task, undefined);
  assert.equal(lane.get(c.id).task, undefined);
  // a coalesced request keeps its task and returns it
  assert.equal(lane.enqueue({ repo: 'env-a', branch: 'feat', session: 's1' }).task, 'T-261129-aaaaaa');
});

test('--for: the task is the one of the session that gets the wake', () => {
  const w = makeWorld(); w.branch('feat', { 'a.js': '1\n' });
  const lane = mk(w, (s) => ({ worker: 'T-261129-cccccc', boss: 'T-261129-dddddd' })[s] || null);
  const a = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 'boss', forSession: 'worker' });
  assert.equal(lane.get(a.id).task, 'T-261129-cccccc');
});

test('landedFor: the task\'s merges, and the developer\'s since its goal under another task id, each with its commit messages', async () => {
  const w = makeWorld(); w.branch('work', { 'a.js': '1\n' }); w.branch('later', { 'b.js': '1\n' }); w.branch('peer', { 'c.js': '1\n' });
  const lane = mk(w, () => 'T-261129-aaaaaa');
  lane.start();
  const ids = [];
  for (const [branch, session, task] of [['work', 's1', 'T-261129-eeeeee'], ['later', 's1'], ['peer', 's2', 'T-261129-bbbbbb']]) {
    const r = await lane.wait(lane.enqueue({ repo: 'env-a', branch, session, task }).id, 30000);
    assert.equal(r.state, 'merged', JSON.stringify(r));
    ids.push(r.id);
  }
  await lane.idle();
  const got = await lane.landedFor({ task: 'T-261129-aaaaaa', session: 's1', sinceMs: 0 });
  assert.deepEqual(got.map((m) => m.id), ids.slice(0, 2));
  assert.deepEqual(got.map((m) => m.task), ['T-261129-eeeeee', 'T-261129-aaaaaa']);
  for (const m of got) { assert.ok(m.mergeSha); assert.equal(m.commits.length, 1); assert.match(m.commits[0].sha, /^[0-9a-f]{40}$/); assert.ok(m.commits[0].message); }
  // another task, and no known goal time: only the task's own requests
  assert.deepEqual((await lane.landedFor({ task: 'T-261129-aaaaaa', session: 's1' })).map((m) => m.id), [ids[1]]);
  assert.deepEqual(await lane.landedFor({ task: 'T-261129-aaaaaa', session: 's1', sinceMs: Date.now() + 3600e3 }).then((x) => x.map((m) => m.id)), [ids[1]]);
});

// 2026-11-30: a developer kept typing the id of its finished round, so the new round's work was filed under the old task
test('an earlier task of the session is refused unless it is waiting on something, has the branch already, or is a follow-up', () => {
  const w = makeWorld(); for (const b of ['one', 'two', 'three', 'four']) w.branch(b, { [`${b}.js`]: '1\n' });
  const tasks = createTasks({ stateDir: tmp('lane-task-ev-') }), OLD = 'T-261129-aaaaaa', NOW = 'T-261130-bbbbbb', OTHER = 'T-261130-cccccc';
  tasks.record(OLD, 'goal', { session: 'dev' }); tasks.record(NOW, 'goal', { session: 'dev' }); tasks.record(OTHER, 'goal', { session: 'peer' });
  const lane = createIntegrationLane({ stateDir: tmp('lane-task-'), config: { repos: { 'env-a': w.cfg({ settleMs: 5000 }) } }, taskOf: () => NOW,
    staleTask: (t, s) => tasks.staleFor(t, s, NOW), settleQuietMs: 0, pollMs: 5, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  const ask = (branch, task, x = {}) => lane.enqueue({ repo: 'env-a', branch, session: 'dev', task, ...x });
  assert.throws(() => ask('one', OLD), (e) => e.code === 'E_INVALID' && e.message.includes(NOW) && e.message.includes('--follow-up'));
  assert.equal(lane.list({}).length, 0);   // nothing was queued
  assert.equal(ask('one', undefined).task, NOW);
  assert.equal(ask('two', OTHER).task, OTHER);   // another session's task: named on purpose
  assert.equal(ask('three', OLD, { followUp: true }).task, OLD);
  tasks.reopen(OLD, { cause: 'tester', line: '1', lineText: 'x' });
  assert.equal(ask('four', OLD).task, OLD);
});

test('staleFor: a held or deferred line keeps the old id; the same branch filed before keeps it too', () => {
  const tasks = createTasks({ stateDir: tmp('lane-task-owes-') }), NOW = 'T-261130-bbbbbb';
  const old = (id, kind, x) => { tasks.record(id, 'goal', { session: 'dev' }); if (kind) tasks.record(id, kind, x); return tasks.staleFor(id, 'dev', NOW); };
  assert.equal(old('T-261129-000001'), NOW);
  assert.equal(old('T-261129-000002', 'held', { lines: [{ line: '1', text: 'x' }] }), null);
  assert.equal(old('T-261129-000003', 'deferred', { line: '1', lineText: 'x', until: '2999-01-01' }), null);
  assert.equal(old('T-261129-000004', 'deferred', { line: '1', lineText: 'x', until: '2000-01-01' }), null);   // due, not judged
  assert.equal(tasks.staleFor(NOW, 'dev', NOW), null);
  assert.equal(tasks.staleFor('T-261129-000001', 'dev', null), null);

  const w = makeWorld(); w.branch('feat', { 'a.js': '1\n' });
  let stale = false;
  const lane = createIntegrationLane({ stateDir: tmp('lane-task-same-'), config: { repos: { 'env-a': w.cfg({ settleMs: 5000 }) } }, staleTask: () => (stale ? NOW : null),
    settleQuietMs: 0, pollMs: 5, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  const first = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 'dev', task: 'T-261129-000001' });
  lane.cancel(first.id, { session: 'dev' });
  stale = true;
  assert.equal(lane.enqueue({ repo: 'env-a', branch: 'feat', session: 'dev', task: 'T-261129-000001' }).task, 'T-261129-000001');
});

// 2026-11-30: the reply to a second request for a queued branch showed only the id that was kept
test('a different task id for an already queued branch is kept out and named in the reply', () => {
  const w = makeWorld(); w.branch('feat', { 'a.js': '1\n' });
  const lane = mk(w, () => 'T-261129-aaaaaa');
  const a = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 's1' });
  const b = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 's1', task: 'T-261129-bbbbbb', followUp: true });
  assert.deepEqual([b.id, b.coalesced, b.task, b.ignoredTask], [a.id, true, 'T-261129-aaaaaa', 'T-261129-bbbbbb']);
  assert.equal(lane.get(a.id).task, 'T-261129-aaaaaa');
  for (const task of [undefined, 'T-261129-aaaaaa', 'not-a-task']) assert.equal(lane.enqueue({ repo: 'env-a', branch: 'feat', session: 's1', task }).ignoredTask, undefined);
});
