// Tests while queued (manager 2026-11-29): a queued request is tested on the target plus the requests ahead of it; the turn
// reuses a green result only for the exact tested trees; every other case tests again. Real throwaway git repos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createIntegrationLane } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const until = async (f, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await new Promise((r) => setTimeout(r, 20)); } return false; };
// The test command logs "<where> <TEST_SLOTS>" per merged tree. `slow` in the tree makes the real (turn) run of it take `secs`;
// `prefail` makes the run while queued red; `preslow` makes the run while queued take 6 s.
const testCmd = (log, secs = 3) => `t=$(git rev-parse HEAD^{tree}); case "$PWD" in *-t) w=queued;; *) w=turn;; esac; echo "$w \${TEST_SLOTS:-none}" >> ${log}/$t;`
  + ` [ $w = turn ] && [ -f slow ] && sleep ${secs}; [ $w = queued ] && [ -f preslow ] && sleep 6; [ $w = queued ] && [ -f prefail ] && exit 1;`
  + ' [ $w = turn ] && [ -f bad ] && exit 1; true';
const mk = (w, extra = {}) => {
  const log = tmp('pt-log-');
  const lane = createIntegrationLane({ stateDir: tmp('lane-state-'), settleQuietMs: 0, pollMs: 1,
    config: { repos: { 'env-a': w.cfg({ test: testCmd(log, extra.secs), testWhileQueued: true, ...extra.cfg }) } } });
  lane.start();
  const runs = () => Object.fromEntries(fs.readdirSync(log).map((f) => [f, fs.readFileSync(path.join(log, f), 'utf8').trim().split('\n')]));
  return { lane, runs, log };
};
const add = (lane, branch) => lane.enqueue({ repo: 'env-a', branch, session: 's1' }).id;
const testStep = (r) => r.steps.filter((s) => s.name === 'test').at(-1);
const treeRuns = (runs, where) => Object.values(runs).flat().filter((l) => l.startsWith(where));

test('a request tested while queued on the target plus the one ahead reuses that result at its turn', async () => {
  const w = makeWorld(); w.branch('a', { 'slow': '1\n', 'a.js': 'a\n' }); w.branch('b', { 'b.js': 'b\n' });
  const { lane, runs } = mk(w);
  const a = add(lane, 'a'); await until(() => lane.get(a).state === 'running'); const b = add(lane, 'b');
  await until(() => lane.get(b).preTest);
  await lane.idle();
  assert.equal(lane.get(a).state, 'merged'); assert.equal(lane.get(b).state, 'merged', JSON.stringify(lane.get(b)));
  const t = testStep(lane.get(b));
  assert.ok(t.info?.reused, JSON.stringify(t)); assert.match(t.tail, /passed its tests while queued/);
  assert.deepEqual(lane.get(b).preTest.ahead.map(([id]) => id), [a]);
  const mine = Object.entries(runs()).find(([, l]) => l.some((x) => x.startsWith('queued')) && l.length === 1);
  assert.ok(mine, `the final tree ran once, while queued: ${JSON.stringify(runs())}`);
  assert.equal(mine[1][0], 'queued 1', 'at most one big test run on the host: TEST_SLOTS=1');
  lane.stop(); await lane.idle();
});

test('a request ahead that returns drops the results built on it; the next one tests again at its turn', async () => {
  const w = makeWorld(); w.branch('a', { 'slow': '1\n', 'bad': '1\n' }); w.branch('b', { 'b.js': 'b\n' });
  const { lane } = mk(w);
  const a = add(lane, 'a'); await until(() => lane.get(a).state === 'running'); const b = add(lane, 'b');
  await until(() => lane.get(b).preTest);
  assert.deepEqual(lane.get(b).preTest.ahead.map(([id]) => id), [a]);
  await until(() => lane.get(a).state === 'returned');
  await lane.idle();
  assert.equal(lane.get(b).state, 'merged');
  assert.ok(!testStep(lane.get(b)).info?.reused, 'tested again');
  assert.ok(!lane.get(b).preTest || lane.get(b).preTest.ahead.length === 0, 'the result built on the returned request is gone');
  lane.stop(); await lane.idle();
});

test('a target that moved outside the lane after the run while queued: the tree differs, the turn tests again', async () => {
  const w = makeWorld(); w.branch('a', { 'slow': '1\n' }); w.branch('b', { 'b.js': 'b\n' });
  const { lane } = mk(w, { secs: 4 });
  const a = add(lane, 'a'); await until(() => lane.get(a).state === 'running'); const b = add(lane, 'b');
  await until(() => lane.get(b).preTest);
  w.moveMain({ 'other.js': 'moved\n' });
  await lane.idle();
  assert.equal(lane.get(b).state, 'merged', JSON.stringify(lane.get(b)));
  assert.ok(!testStep(lane.get(b)).info?.reused, 'not the tested tree: tested again');
  lane.stop(); await lane.idle();
});

test('a branch that moved after its run while queued is tested again', async () => {
  const w = makeWorld(); w.branch('a', { 'slow': '1\n' }); w.branch('b', { 'b.js': 'b\n' });
  const { lane } = mk(w, { secs: 4 });
  const a = add(lane, 'a'); await until(() => lane.get(a).state === 'running'); const b = add(lane, 'b');
  await until(() => lane.get(b).preTest);
  w.branch('b', { 'b2.js': 'more\n' });
  await lane.idle();
  assert.equal(lane.get(b).state, 'merged');
  assert.ok(!testStep(lane.get(b)).info?.reused);
  lane.stop(); await lane.idle();
});

test('a red run while queued is never reused: the turn tests and decides', async () => {
  const w = makeWorld(); w.branch('a', { 'slow': '1\n' }); w.branch('b', { 'prefail': '1\n' });
  const { lane, runs } = mk(w);
  const a = add(lane, 'a'); await until(() => lane.get(a).state === 'running'); const b = add(lane, 'b');
  await until(() => treeRuns(runs(), 'queued').length >= 1);
  await lane.idle();
  assert.equal(lane.get(b).state, 'merged');
  assert.ok(!lane.get(b).preTest); assert.ok(!testStep(lane.get(b)).info?.reused);
  lane.stop(); await lane.idle();
});

test('the turn never waits for its own run while queued: it is stopped and the turn tests', async () => {
  const w = makeWorld(); w.branch('a', { 'a.js': 'a\n', 'slow': '1\n' }); w.branch('b', { 'preslow': '1\n' });
  const { lane, runs } = mk(w, { secs: 1 });
  const a = add(lane, 'a'); await until(() => lane.get(a).state === 'running'); const b = add(lane, 'b');
  await until(() => treeRuns(runs(), 'queued').length >= 1);
  const t0 = Date.now();
  await lane.idle();
  assert.ok(Date.now() - t0 < 5000, `the 6 s run while queued was stopped (${Date.now() - t0} ms)`);
  assert.equal(lane.get(b).state, 'merged'); assert.ok(!testStep(lane.get(b)).info?.reused);
  lane.stop(); await lane.idle();
});

test('switched off (testWhileQueued not set): nothing runs while queued', async () => {
  const w = makeWorld(); w.branch('a', { 'slow': '1\n' }); w.branch('b', { 'b.js': 'b\n' });
  const { lane, runs } = mk(w, { cfg: { testWhileQueued: undefined } });
  const a = add(lane, 'a'); await until(() => lane.get(a).state === 'running'); add(lane, 'b');
  await lane.idle();
  assert.deepEqual(treeRuns(runs(), 'queued'), []);
  lane.stop(); await lane.idle();
});

test('a lane run left by the previous server (KillMode=process) is stopped at start; runs elsewhere are not', async () => {
  const { spawn } = await import('node:child_process');
  const stateDir = tmp('lane-state-'); const wt = path.join(stateDir, 'integration', 'wt', 'int-abc'); fs.mkdirSync(wt, { recursive: true });
  const other = tmp('not-lane-');
  const left = spawn('sh', ['-c', 'sleep 30'], { cwd: wt, detached: true, stdio: 'ignore' });
  const keep = spawn('sh', ['-c', 'sleep 30'], { cwd: other, detached: true, stdio: 'ignore' });
  const gone = new Promise((r) => left.on('exit', r));
  try {
    const lane = createIntegrationLane({ stateDir, settleQuietMs: 0, pollMs: 1, config: { repos: {} } });
    lane.start();
    assert.ok(await Promise.race([gone.then(() => true), new Promise((r) => setTimeout(() => r(false), 3000))]), 'the leftover run was stopped');
    assert.equal(keep.exitCode, null, 'a process outside <state>/integration/wt keeps running');
    lane.stop(); await lane.idle();
  } finally { try { process.kill(-left.pid, 'SIGKILL'); } catch {} try { process.kill(-keep.pid, 'SIGKILL'); } catch {} }
});
