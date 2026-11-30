// A self deploy is "deployed" before its restart runs: its tester starts only once the running dashboard has loaded the merged code
// (tester-worker.js `wait-load` rows, onLoaded), exactly once, also across that restart; a wait is never dropped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTesterWorker, pendingLoads, LOAD_LATE_MS } from '../tester-worker.js';
import { createDashboardLoad } from '../dashboard-load.js';
import { tmp } from './helpers-tmp.js';

const TASK = 'T-261129-abc123', SHA = 'b'.repeat(40), OLD = 'a'.repeat(40);
const req = (x = {}) => ({ id: 'int-1a2290000000abcde', repo: 'mycodebox', branch: 'feat/x', state: 'deployed', deployScope: 'server', task: TASK, session: 'dev-1', mergeSha: SHA, sha: SHA, selfDeploy: { restart: 'scheduled' }, ...x });
const FINAL = { final: true, state: 'deployed' };

// `box.running` is the commit the dashboard process runs; process() is a new server process on the same state dir
const world = () => {
  const stateDir = tmp('tester-load-');
  const box = { running: OLD, now: Date.parse('2026-11-30T12:00:00Z'), goal: 'line of this round', broken: false };
  const started = [], late = [];
  const dashboardLoad = createDashboardLoad({ liveCheckoutOf: (repo) => (repo === 'mycodebox' ? '/tmp/live' : null),
    running: () => box.running, contains: async (dir, newer, older) => newer === older });
  const process = () => createTesterWorker({ stateDir, mode: () => 'live', dirOf: () => '/tmp/checkout', now: () => box.now,
    goalOf: async () => ({ goal: box.goal, parts: [box.goal] }),
    startSession: async (o) => { started.push(o); },
    loadedOf: async (r) => { if (box.broken) throw new Error('git failed'); return dashboardLoad(r); },
    onLate: (w) => { late.push(w.request); }, log: { error: () => {} } });
  return { box, started, late, process };
};

test('no tester starts while the running dashboard lacks the merged code, also when the load check fails', async () => {
  const { box, started, process } = world();
  const w = process();
  await w.onLane(req(), FINAL); await w.onLane(req(), FINAL);
  await w.onLoaded();
  box.broken = true; await w.onLoaded();
  assert.equal(started.length, 0);
  assert.deepEqual(w.read().map((r) => r.kind), ['wait-load']);
  assert.equal(w.runOf(req().id), null);
});

test('a coalesced or unlaunched restart waits too', async () => {
  for (const restart of ['coalesced', 'launch_failed']) {
    const { started, process } = world();
    const w = process();
    await w.onLane(req({ selfDeploy: { restart } }), FINAL);
    assert.equal(started.length, 0, restart);
    assert.equal(pendingLoads(w.read()).length, 1, restart);
  }
});

test('after the restart that loads the code, the new process starts exactly one tester, with the goal as given at the deploy', async () => {
  const { box, started, process } = world();
  await process().onLane(req(), FINAL);
  box.goal = 'a later round'; box.running = SHA;
  const w = process();
  await Promise.all([w.onLoaded(), w.onLoaded(), w.onLane(req(), FINAL)]);
  await w.onLoaded(); await w.onLane(req(), FINAL);
  await process().onLoaded();
  assert.equal(started.length, 1);
  assert.deepEqual(w.runOf(req().id).lineTexts, ['line of this round']);
  assert.equal(pendingLoads(w.read()).length, 0);
});

test('without a restart to wait for, the tester starts at once', async () => {
  for (const x of [{ repo: 'virtualpytest', selfDeploy: undefined }, { state: 'merged', deployScope: null, selfDeploy: undefined }, { selfDeploy: { restart: 'skipped' } }]) {
    const { started, process } = world();
    const w = process();
    await w.onLane(req(x), FINAL);
    assert.equal(started.length, 1, JSON.stringify(x));
    assert.deepEqual(pendingLoads(w.read()), []);
  }
});

test('at the limit: the manager is told once, the wait stays, and the tester still starts when the code loads', async () => {
  const { box, started, late, process } = world();
  const w = process();
  await w.onLane(req(), FINAL);
  box.now += LOAD_LATE_MS - 1000; await w.onLoaded();
  assert.deepEqual(late, []);
  box.now += 2000; await w.onLoaded(); await w.onLoaded(); await process().onLoaded();
  assert.deepEqual(late, [req().id]);
  box.now += 30 * 86400000; await w.onLoaded();
  assert.equal(pendingLoads(w.read()).length, 1);
  assert.equal(started.length, 0);
  box.running = SHA; await w.onLoaded();
  assert.equal(started.length, 1);
});

test('held and due lines start no second tester while the task waits for the restart', async () => {
  const { started, process } = world();
  const w = process();
  await w.onLane(req(), FINAL);
  await w.onHeld([{ task: TASK, kind: 'held', request: req().id, lines: [{ line: '1', text: 'x' }], parts: [] }]);
  await w.onDue([{ task: TASK, kind: 'deferred', line: '1', lineText: 'x', until: '2026-11-30', request: req().id }]);
  assert.equal(started.length, 0);
});
