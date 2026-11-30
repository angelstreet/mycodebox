// Ship first, test after (owner 2026-11-30, mycodebox: "we ship and test afterwards"): a repo with `testAfter` and no `test`
// merges and deploys untested; once deployed its new target is tested in the background. Red returns every covered request
// after its deploy (fix forward); nothing is reverted; a restart does not cut
// the run: the next lane takes its result, and only a run that is gone without one runs again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createIntegrationLane, validateConfig } from '../integration-lane.js';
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
