// Ship first, test after (owner 2026-11-30, mycodebox: "we ship and test afterwards"): a repo with `testAfter` and no `test`
// merges and deploys untested; once deployed its new target is tested in the background. Red returns every covered request
// after its deploy (fix forward); nothing is reverted; a restart does not cut
// the run: the next lane takes its result, and only a run that is gone without one runs again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createIntegrationLane, validateConfig } from '../integration-lane.js';
import { integrationText } from '../integration-notify.js';
import { describeAfter, describeAfterResult } from '../integration-routes.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const tick = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await tick(5); }
  throw new Error('condition not met in time');
}
const deploys = () => { let n = 0; return { request: async () => ({ id: `d${++n}` }), wait: async () => ({ ok: true, version: 'v' }) }; };
const mk = (w, cfg, stateDir = tmp('lane-after-'), more = {}) => {
  const lane = createIntegrationLane({ stateDir, config: { repos: { 'env-a': w.cfg({ deploy: { env: 'env-a', defaultScope: 'server' }, ...cfg }) } },
    deploys: deploys(), pollMs: 5, sleep: () => tick(1), testAfterDelayMs: 1, ...more });
  lane.start();
  return lane;
};

test('validateConfig: testAfter is a command string or null', () => {
  const ok = validateConfig({ repos: { a: { clone: '/x', testAfter: 'npm test' } } });
  assert.equal(ok.repos.a.testAfter, 'npm test');
  const bad = validateConfig({ repos: { a: { clone: '/x', testAfter: 3 } } });
  assert.ok(bad.errors.some((e) => /testAfter/.test(e)));
});

test('validateConfig: the settle window before the test after the deploy is configurable per repo', () => {
  assert.equal(validateConfig({ repos: { a: { clone: '/x', testAfterDelaySec: 5 } } }).repos.a.testAfterDelaySec, 5);
  assert.equal(validateConfig({ repos: { a: { clone: '/x', testAfterDelaySec: 0 } } }).repos.a.testAfterDelaySec, 0, 'no wait at all');
  assert.equal(validateConfig({ repos: { a: { clone: '/x', testAfterDelaySec: -1 } } }).repos.a.testAfterDelaySec, undefined, 'a negative wait is not a wait');
  assert.equal(validateConfig({ repos: { a: { clone: '/x' } } }).repos.a.testAfterDelaySec, undefined, 'the lane default otherwise');
});

test('no lane test: merged and deployed at once, then tested after the deploy (green: stays deployed)', async () => {
  const w = makeWorld();
  const marker = path.join(tmp('lane-after-m-'), 'ran');
  w.branch('feat-a', { 'a.js': 'a\n' });
  const lane = mk(w, { testAfter: `echo "$V2_BASE_SHA" > ${marker}` });
  const r = lane.enqueue({ repo: 'env-a', branch: 'feat-a', session: 's1', deploy: 'server' });
  await until(() => lane.get(r.id).state === 'deployed');
  assert.ok(!lane.get(r.id).steps.some((s) => s.name === 'test'), 'no test before the merge');
  await until(() => lane.get(r.id).testAfterResult);
  const x = lane.get(r.id);
  assert.equal(x.testAfterResult.ok, true); assert.equal(x.state, 'deployed'); assert.equal(x.testAfter, undefined);
  assert.match(fs.readFileSync(marker, 'utf8'), /^[0-9a-f]{40}$/m, 'the test ran with the target before the merge as its base');
  lane.stop();
});

test('red after the deploy: the request is returned after its deploy, told to fix forward, nothing reverted', async () => {
  const w = makeWorld();
  w.branch('feat-b', { 'b.js': 'b\n' });
  const lane = mk(w, { testAfter: 'echo "✖ the widget renders"; exit 1' });
  const r = lane.enqueue({ repo: 'env-a', branch: 'feat-b', session: 's2', deploy: 'server' });
  await until(() => lane.get(r.id).state === 'returned_after_deploy');
  const x = lane.get(r.id);
  assert.equal(x.testAfterResult.ok, false);
  assert.match(x.reason, /tests after the deploy red/); assert.match(x.reason, /fix forward/);
  lane.stop();
});

test('the red after the deploy names the slowest test files (owner 2026-12-03)', async () => {
  const w = makeWorld();
  w.branch('feat-c', { 'c.js': 'c\n' });
  const lane = mk(w, { testAfter: 'echo "test-run: slowest test files: test/slow.test.js (27.3 s), test/other.test.js (12.1 s)"; echo "\u2716 the widget renders"; exit 1' });
  const r = lane.enqueue({ repo: 'env-a', branch: 'feat-c', session: 's3', deploy: 'server' });
  await until(() => lane.get(r.id).state === 'returned_after_deploy');
  const x = lane.get(r.id);
  assert.match(x.reason, /slowest test files: test\/slow\.test\.js \(27\.3 s\)/, JSON.stringify(x.reason));
  lane.stop();
});

// Main red after the deploy (2026-12-03): a red run whose failing tests fail on the tree before the merge too is main's own red.
// The session that asked for the integration has nothing to fix, so it is not told to fix forward.
const RED_TEST = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('main broke', () => { assert.equal(1, 2); });\n";
const OWN_TEST = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('branch broke', () => { assert.equal(3, 4); });\n";
const NODE_TEST = 'node --test --test-reporter=spec t/*.test.js';
const NODE_BASE = 'node --test --test-reporter=spec';

test('main red after the deploy: the failing test fails on the tree before the merge too, so the merge is not blamed', async () => {
  const w = makeWorld();
  w.moveMain({ 't/red.test.js': RED_TEST }, 'main goes red');   // main is already red before this merge
  w.branch('feat-c', { 'c.js': 'c\n' });
  const lane = mk(w, { testAfter: NODE_TEST, baseTest: NODE_BASE });
  const r = lane.enqueue({ repo: 'env-a', branch: 'feat-c', session: 's3', deploy: 'server' });
  await until(() => lane.get(r.id).state === 'returned_after_deploy');
  const x = lane.get(r.id);
  assert.equal(x.testAfterResult.ok, false);
  assert.equal(x.outcome, 'test_after_main_red', x.reason);
  assert.match(x.reason, /main is red/);
  assert.doesNotMatch(x.reason, /fix forward/, 'nothing to fix on the branch');
  assert.ok(x.testAfterResult.mainRed, 'the verdict is kept with the result');
  assert.equal(x.redRun, undefined, 'no session is named to fix main\'s red');
  assert.match(integrationText(x), /Nothing to fix on your branch/, 'the session is told so');
  assert.doesNotMatch(integrationText(x), /fix it on a new commit/, 'not told to fix forward');
  lane.stop();
});

test('a failure of the branch\'s own after the deploy is still the branch\'s: not main red', async () => {
  const w = makeWorld();
  w.moveMain({ 't/green.test.js': "import { test } from 'node:test';\ntest('main fine', () => {});\n" }, 'main moves');
  w.branch('feat-d', { 't/own.test.js': OWN_TEST });
  const lane = mk(w, { testAfter: NODE_TEST, baseTest: NODE_BASE });
  const r = lane.enqueue({ repo: 'env-a', branch: 'feat-d', session: 's4', deploy: 'server' });
  await until(() => lane.get(r.id).state === 'returned_after_deploy');
  const x = lane.get(r.id);
  assert.equal(x.outcome, 'test_after', x.reason);
  assert.match(x.reason, /fix forward/);
  assert.equal(x.testAfterResult.mainRed, undefined);
  lane.stop();
});

// suggestion 12 (2026-12-03): a red run whose failing tests already pass on the target's tip (another merge fixed them) names
// no session to fix it: the merge stays deployed and says so.
const FIXED_TEST = "import { test } from 'node:test';\ntest('branch broke', () => {});\n";
test('red after the deploy, but the failing tests pass on the moved target: not returned, nobody named to fix it', async () => {
  const w = makeWorld();
  w.branch('feat-f', { 't/own.test.js': OWN_TEST });
  const lane = mk(w, { testAfter: NODE_TEST, baseTest: NODE_BASE }, undefined, { testAfterDelayMs: 1500 });
  const r = lane.enqueue({ repo: 'env-a', branch: 'feat-f', session: 's6', deploy: 'server' });
  await until(() => lane.get(r.id).state === 'deployed');
  w.moveMain({ 't/own.test.js': FIXED_TEST }, 'another session fixes the test');   // before the test after the deploy starts
  const fixedTip = w.main();
  await until(() => lane.get(r.id).testAfterResult, 20000);
  const x = lane.get(r.id);
  assert.equal(x.testAfterResult.ok, false, 'the run itself was red');
  assert.equal(x.state, 'deployed', x.reason);
  assert.equal(x.outcome, 'test_after_fixed_on_target');
  assert.equal(x.testAfterResult.fixedOn.sha, fixedTip);
  assert.equal(x.redRun, undefined, 'nobody is named to fix it');
  assert.match(describeAfterResult(x), /pass on the target .*nothing to fix/);
  lane.stop();
});

test('red after the deploy and still red on the moved target: returned as before', async () => {
  const w = makeWorld();
  w.branch('feat-g', { 't/own.test.js': OWN_TEST });
  const lane = mk(w, { testAfter: NODE_TEST, baseTest: NODE_BASE }, undefined, { testAfterDelayMs: 1500 });
  const r = lane.enqueue({ repo: 'env-a', branch: 'feat-g', session: 's7', deploy: 'server' });
  await until(() => lane.get(r.id).state === 'deployed');
  w.moveMain({ 'other.js': 'x\n' }, 'main moves, the test is not fixed');
  await until(() => lane.get(r.id).state === 'returned_after_deploy', 20000);
  const x = lane.get(r.id);
  assert.equal(x.outcome, 'test_after', x.reason);
  assert.equal(x.testAfterResult.fixedOn, undefined);
  lane.stop();
});

test('a pending test after the deploy gets a result from the next lane (a self-deploy restart)', async () => {
  const w = makeWorld();
  const stateDir = tmp('lane-after-r-');
  w.branch('feat-c', { 'c.js': 'c\n' });
  const gate = path.join(tmp('lane-after-g-'), 'go');
  // first lane: the test waits for a file that never comes before stop(); the request stays pending
  const lane = mk(w, { testAfter: `while [ ! -e ${gate} ]; do sleep 0.05; done` }, stateDir);
  const r = lane.enqueue({ repo: 'env-a', branch: 'feat-c', session: 's3', deploy: 'server' });
  await until(() => lane.get(r.id).state === 'deployed');
  lane.stop();
  assert.equal(lane.get(r.id).testAfter, 'pending');
  fs.writeFileSync(gate, '');
  await lane.idle();   // the cut run ends before the next lane uses the same state dir and worktree path (it raced it under load)
  const again = mk(w, { testAfter: 'true' }, stateDir);
  await until(() => again.get(r.id)?.testAfterResult);
  assert.equal(again.get(r.id).testAfterResult.ok, true);
  again.stop();
});

// One merge deployed by a first lane that is then stopped (the restart) while its test still waits for `gate`
async function restartDuringTest(name, then = '') {
  const w = makeWorld(), stateDir = tmp('lane-after-s-'), d = tmp('lane-after-f-');
  const gate = path.join(d, 'go'), runs = path.join(d, 'runs');
  w.branch(name, { [`${name}.js`]: 'x\n' });
  const lane = mk(w, { testAfter: `echo run >> ${runs}; while [ ! -e ${gate} ]; do sleep 0.05; done; ${then || 'true'}` }, stateDir);
  const r = lane.enqueue({ repo: 'env-a', branch: name, session: 's', deploy: 'server' });
  await until(() => fs.existsSync(runs));
  lane.stop();
  await lane.idle();
  const kept = path.join(stateDir, 'integration', 'after-run', 'env-a.json');
  const { job } = JSON.parse(fs.readFileSync(kept, 'utf8'));
  return { w, stateDir, gate, kept, job, r, count: () => fs.readFileSync(runs, 'utf8').trim().split('\n').length };
}

test('a restart does not start the test over: the next lane waits for the same run and saves its result', async () => {
  const x = await restartDuringTest('feat-d');
  const again = mk(x.w, { testAfter: 'exit 1' }, x.stateDir);   // would turn it red if it were run again
  await tick(100);
  assert.equal(again.get(x.r.id).testAfter, 'pending');
  fs.writeFileSync(x.gate, '');
  await until(() => again.get(x.r.id).testAfterResult);
  assert.equal(again.get(x.r.id).testAfterResult.ok, true);
  assert.equal(x.count(), 1);
  await until(() => !fs.existsSync(x.kept));
  assert.ok(!fs.existsSync(x.job.out) && !fs.existsSync(x.job.exit), 'the raw output is removed');
  again.stop();
});

test('a run that ended while no server was up is saved by the next one, even 3 h later, with its output', async () => {
  const x = await restartDuringTest('feat-e', 'echo "✖ the widget renders"; exit 1');
  fs.writeFileSync(x.gate, '');
  await until(() => fs.existsSync(x.job.exit));
  const again = mk(x.w, { testAfter: 'true' }, x.stateDir, { now: () => Date.now() + 3 * 3600e3 });
  await until(() => again.get(x.r.id).state === 'returned_after_deploy');
  const res = again.get(x.r.id).testAfterResult;
  assert.equal(res.ok, false);
  assert.match(fs.readFileSync(res.log, 'utf8'), /the widget renders[^]*\[lane: exit 1\]/);
  assert.match(again.get(x.r.id).reason, /after\.log/);
  assert.equal(x.count(), 1);
  again.stop();
});

test('a run that is gone with no result (a reboot) runs again', async () => {
  const x = await restartDuringTest('feat-f');
  process.kill(-x.job.pid, 'SIGKILL');   // the leader goes before it can write an exit code
  fs.writeFileSync(x.gate, '');          // ends the test's own loop (`timeout` leads its own group)
  const marker = path.join(tmp('lane-after-m2-'), 'ran');
  const again = mk(x.w, { testAfter: `touch ${marker}` }, x.stateDir);
  await until(() => again.get(x.r.id).testAfterResult);
  assert.equal(again.get(x.r.id).testAfterResult.ok, true);
  assert.ok(fs.existsSync(marker));
  again.stop();
});

// 2026-11-30: a full run took 17 of its 30 min; on a busier host the limit would have returned every covered merge unfailed
const SHORT = 0.02;   // testTimeoutMin: 1.2 s
async function timing(cmd, more = {}) {
  const w = makeWorld(), items = [], stateDir = tmp('lane-after-t-');
  w.branch('slow-run', { 'x.js': 'x\n' });
  const lane = mk(w, { testAfter: cmd, testTimeoutMin: SHORT }, stateDir, { managerItem: async (i) => { items.push(i); }, ...more });
  const r = lane.enqueue({ repo: 'env-a', branch: 'slow-run', session: 's9', deploy: 'server' });
  await until(() => lane.get(r.id).state === 'deployed');
  return { w, lane, items, stateDir, id: r.id };
}

test('a run that times out with no failed test returns nothing and is run again', async () => {
  const flag = path.join(tmp('lane-after-tf-'), 'once');
  const t = await timing(`if [ -e ${flag} ]; then exit 0; fi; touch ${flag}; echo "✔ a (1ms)"; sleep 30`);
  await until(() => t.lane.get(t.id).testAfterResult, 20000);
  const x = t.lane.get(t.id);
  assert.equal(x.testAfterResult.ok, true); assert.equal(x.state, 'deployed'); assert.equal(x.testAfterTimeouts, 1);
  assert.ok(!t.items.some((i) => /test-after/.test(i.key)), JSON.stringify(t.items));
  t.lane.stop(); await t.lane.idle();
});

test('a run that keeps timing out: three runs, then the manager is told once; no merge is returned', async () => {
  const runs = path.join(tmp('lane-after-tk-'), 'runs');
  const t = await timing(`echo run >> ${runs}; sleep 30`);
  await until(() => t.items.some((i) => /test-after-timeout$/.test(i.key)), 30000);
  await tick(200);
  const x = t.lane.get(t.id);
  assert.equal(x.state, 'deployed'); assert.equal(x.testAfter, undefined); assert.equal(x.testAfterResult, undefined);
  assert.equal(fs.readFileSync(runs, 'utf8').trim().split('\n').length, 3);
  const told = t.items.filter((i) => /test-after/.test(i.key));
  assert.equal(told.length, 1); assert.ok(told[0].body.includes(t.id) && /3 times/.test(told[0].body), told[0].body);
  assert.deepEqual(t.lane.afterRuns(), []);
  t.lane.stop(); await t.lane.idle();
});

test('a timed-out run in which a test had already failed is red, as before', async () => {
  const t = await timing('echo "  ✖ the widget renders (3.2ms)"; sleep 30');
  await until(() => t.lane.get(t.id).state === 'returned_after_deploy', 20000);
  const x = t.lane.get(t.id);
  assert.deepEqual(x.testAfterResult.failing, ['the widget renders']);
  assert.match(x.reason, /timed out/);
  t.lane.stop(); await t.lane.idle();
});

test('afterRuns names the running test: when it started, what it covers and what waits', async () => {
  const w = makeWorld(), gate = path.join(tmp('lane-after-st-'), 'go');
  w.branch('one', { 'one.js': '1\n' }); w.branch('two', { 'two.js': '2\n' });
  const lane = mk(w, { testAfter: `n=0; while [ ! -e ${gate} ] && [ $n -lt 600 ]; do sleep 0.05; n=$((n+1)); done` });
  const a = lane.enqueue({ repo: 'env-a', branch: 'one', session: 's1', deploy: 'server' }).id;
  await until(() => lane.afterRuns()[0]?.running);
  const b = lane.enqueue({ repo: 'env-a', branch: 'two', session: 's2', deploy: 'server' }).id;
  await until(() => lane.get(b).state === 'deployed');
  const [s] = lane.afterRuns('env-a');
  assert.equal(s.running.headId, a); assert.deepEqual(s.running.covers, [a]); assert.deepEqual(s.waiting, [b]);
  assert.ok(Date.parse(s.running.startedAt) > 0); assert.ok(s.running.limitMin > 0);
  assert.deepEqual(lane.afterRuns('other'), []);
  assert.match(describeAfter(s), /running since \d{4}-.*covers 1 merge; 1 more waiting/);
  assert.match(describeAfter({ repo: 'env-a', running: null, waiting: [a, b] }), /not started yet, 2 merges waiting/);
  fs.writeFileSync(gate, '');
  await until(() => lane.get(b).testAfterResult, 20000);
  assert.deepEqual(lane.afterRuns(), []);
  lane.stop(); await lane.idle();
});
