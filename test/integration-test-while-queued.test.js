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
// `prefail` makes the run while queued red; `preslow` makes the run while queued take 30 s, then log "queued-done" (absent when it was stopped).
const testCmd = (log, secs = 3) => `t=$(git rev-parse HEAD^{tree}); case "$PWD" in *-t) w=queued;; *) w=turn;; esac; echo "$w \${TEST_SLOTS:-none}\${TEST_LANE:+ lane}" >> ${log}/$t;`
  + ` [ $w = turn ] && [ -f slow ] && sleep ${secs}; [ $w = queued ] && [ -f preslow ] && sleep 30 && echo queued-done >> ${log}/$t; [ $w = queued ] && [ -f prefail ] && exit 1;`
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
  assert.equal(mine[1][0], 'queued 1', 'at most one big test run on the host: TEST_SLOTS=1, and not the lane\'s ticket');
  assert.deepEqual(treeRuns(runs(), 'turn'), ['turn none lane'], 'only the run of a turn takes the lane\'s ticket');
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
  // a stopped run never logs queued-done; the bound only tells a 30 s wait from a stop, so host load cannot turn it red
  assert.ok(Date.now() - t0 < 20000, `the 30 s run while queued was stopped (${Date.now() - t0} ms)`);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(treeRuns(runs(), 'queued-done'), [], 'the run while queued never finished');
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

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitFor = async (f, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await new Promise((r) => setTimeout(r, 20)); } return f(); };

test('a lane run left by the previous server (KillMode=process) is stopped at start; a process merely in a lane worktree is not', async () => {
  const { spawn } = await import('node:child_process');
  const { createDefaultRun } = await import('../integration-lane.js');
  const stateDir = tmp('lane-state-'); const wt = path.join(stateDir, 'integration', 'wt', 'int-abc'); fs.mkdirSync(wt, { recursive: true });
  const groupsDir = path.join(stateDir, 'integration', 'runs');
  // the previous server's run: started through createDefaultRun, recorded under another server pid
  const pidFile = path.join(stateDir, 'leader.pid');
  createDefaultRun({ groupsDir })(`echo $$ > ${pidFile}; sleep 30`, { cwd: wt, timeoutMs: 60_000 });
  assert.ok(await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim()), 'the run started');
  const left = Number(fs.readFileSync(pidFile, 'utf8'));
  const rec = path.join(groupsDir, `${left}.json`);
  fs.writeFileSync(rec, JSON.stringify({ ...JSON.parse(fs.readFileSync(rec, 'utf8')), server: 1 }));
  // a shell someone opened in the same worktree, own group, never started by the lane
  const visitor = spawn('sh', ['-c', 'sleep 30'], { cwd: wt, detached: true, stdio: 'ignore' });
  try {
    const lane = createIntegrationLane({ stateDir, settleQuietMs: 0, pollMs: 1, config: { repos: {} } });
    lane.start();
    assert.ok(await waitFor(() => !alive(left)), 'the leftover lane run was stopped');
    assert.ok(alive(visitor.pid), 'a process in a lane worktree that the lane did not start keeps running');
    assert.equal(fs.existsSync(rec), false, 'its record is dropped');
    lane.stop(); await lane.idle();
  } finally { for (const g of [left, visitor.pid]) try { process.kill(-g, 'SIGKILL'); } catch {} }
});

test('stopOwnLeftRuns signals only a recorded group whose leader is the same process and still leads it: never a parent, a reused pid or a group it did not start', async () => {
  const { spawn } = await import('node:child_process');
  const { stopOwnLeftRuns, procIdentity } = await import('../integration-lane.js');
  const dir = tmp('runs-');
  const rec = (pid, o) => fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ server: 1, ...o }));
  // a parent that is NOT its own group leader (the shape that ended tmux): a child in its group, the record names the parent
  const parentish = spawn('sh', ['-c', 'sleep 30 & wait'], { stdio: 'ignore' });          // same group as this test process
  const leader = spawn('sh', ['-c', 'sleep 30'], { detached: true, stdio: 'ignore' });   // a real group leader
  const reused = spawn('sh', ['-c', 'sleep 30'], { detached: true, stdio: 'ignore' });   // its pid recorded with another start time
  const mine = spawn('sh', ['-c', 'sleep 30'], { detached: true, stdio: 'ignore' });     // recorded by this server
  await waitFor(() => [parentish, leader, reused, mine].every((c) => procIdentity(c.pid)));
  rec(parentish.pid, { start: procIdentity(parentish.pid).start });
  rec(process.pid, { start: procIdentity(process.pid).start });                              // this server itself
  rec(process.ppid, { start: procIdentity(process.ppid).start });                            // its parent
  rec(1, { start: procIdentity(1)?.start ?? '1' });
  rec(leader.pid, { start: procIdentity(leader.pid).start });
  rec(reused.pid, { start: String(Number(procIdentity(reused.pid).start) - 1) });
  rec(mine.pid, { start: procIdentity(mine.pid).start, server: process.pid });
  rec(999999, { start: '5' });                                                              // gone
  fs.writeFileSync(path.join(dir, 'junk.json'), '{');
  const calls = [];
  try {
    const n = stopOwnLeftRuns(dir, { kill: (g, sig) => calls.push([g, sig]) });
    assert.deepEqual(calls, [[leader.pid, 'SIGTERM']], 'only the exact recorded group leader is signalled');
    assert.equal(n, 1);
    assert.deepEqual(fs.readdirSync(dir).sort(), [`${mine.pid}.json`, 'junk.json'].sort(), 'stale records are dropped, this server\'s own is kept');
  } finally { for (const c of [leader, reused, mine]) try { process.kill(-c.pid, 'SIGKILL'); } catch {} try { parentish.kill('SIGKILL'); } catch {} }
});

test('createDefaultRun records the group while it runs and drops the record when it ends', async () => {
  const { createDefaultRun } = await import('../integration-lane.js');
  const groupsDir = tmp('runs-');
  // the parent writes the record right after spawn(); wait for it (up to 2 s) so a fast child does not list the dir first
  const r = await createDefaultRun({ groupsDir })(`i=0; until ls ${groupsDir} | grep -q json || [ $i -ge 100 ]; do sleep 0.02; i=$((i+1)); done; ls ${groupsDir}`, { cwd: groupsDir });
  assert.match(r.out, /^\d+\.json$/m, 'recorded while running');
  assert.deepEqual(fs.readdirSync(groupsDir), [], 'dropped at the end');
});
