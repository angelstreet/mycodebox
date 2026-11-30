// Harness v2 step 1: a lane request carries the task id of its session (tasks.js), or the one `--task` names, and returns it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationLane } from '../integration-lane.js';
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
