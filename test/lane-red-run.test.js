// A red test run after the deploy that returns several merges names one fixer (suggestion 5), and a later green run that ran the
// failed test files marks the earlier returns landed (suggestion 6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createIntegrationLane } from '../integration-lane.js';
import { integrationText } from '../integration-notify.js';
import { describeAfterResult } from '../integration-routes.js';
import { createTasks } from '../tasks.js';
import { ALSO_LINE, provableFailures, ranAsAsked, filesToProve, mayClear, pickFixer, openFixFor, waitsOnOther, redReturn, mainRedReturn, anyRedReturn, mainRedText, CLEAR_WITHIN_MS, STUCK_AFTER_MS } from '../lane-red-run.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const tick = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await tick(5); }
  throw new Error('condition not met in time');
}

const SUMMARY = '✖ failing tests:\n\ntest at test/wire.test.js:12:1\n✖ the wire answers (5ms)\n  Error: reset\n';

test('provableFailures: every failure of the summary must name a test file, else nothing is provable', () => {
  assert.deepEqual(provableFailures(`ℹ fail 1\n\n${SUMMARY}`), ['test/wire.test.js']);
  assert.deepEqual(provableFailures('✖ failing tests:\n\ntest at /w/x/test/a.test.js:1:1\n✖ a (1ms)\n\ntest at test/b.test.js:2:1\n✖ b (1ms)\n'), ['test/a.test.js', 'test/b.test.js']);
  assert.deepEqual(provableFailures('npm error ci failed'), []);
  assert.deepEqual(provableFailures('✖ failing tests:\n\n✖ nowhere (1ms)\n'), [], 'a failure with no location');
  assert.deepEqual(provableFailures('✖ failing tests:\n\ntest at lib/odd.js:1:1\n✖ x (1ms)\n'), []);
  assert.deepEqual(provableFailures(`test-run: plugin tests of claude-plugin/x FAILED (exit 1)\n${SUMMARY}`), [], 'a plugin failure is not covered by a test file');
});

test('ranAsAsked, filesToProve, mayClear: only young test returns whose every failed file ran', () => {
  assert.deepEqual([...ranAsAsked(`x\n${ALSO_LINE} test/a.test.js test/b.test.js\n`)], ['test/a.test.js', 'test/b.test.js']);
  assert.equal(ranAsAsked('test-run: 3 of 9 test files').size, 0);
  const now = Date.parse('2026-01-02T00:00:00Z');
  const r = { repo: 'r', state: 'returned_after_deploy', outcome: 'test_after', mergeSha: 'a'.repeat(40), testAfterResult: { ok: false, at: new Date(now - 1000).toISOString(), sha: 's1', failingFiles: ['test/a.test.js'] } };
  assert.deepEqual(filesToProve([r], 'r', now), ['test/a.test.js']);
  assert.deepEqual(filesToProve([r], 'r', now + CLEAR_WITHIN_MS + 5000), []);
  const go = (patch, ran = ['test/a.test.js']) => mayClear({ ...r, ...patch }, { repo: 'r', sha: 's2', ran: new Set(ran), now });
  assert.equal(go({}), true);
  assert.equal(go({}, ['test/other.test.js']), false, 'the failed file did not run');
  assert.equal(go({ outcome: 'ui_review' }), false);
  assert.equal(go({ uiReviewLive: { verdict: 'fail' } }), false);
  assert.equal(go({ testAfterResult: { ...r.testAfterResult, failingFiles: undefined } }), false);
});

test('a red that main was already red for is answered by a later green run too, but names no fixer', () => {
  const now = Date.parse('2026-01-02T00:00:00Z');
  const r = { repo: 'r', state: 'returned_after_deploy', outcome: 'test_after_main_red', mergeSha: 'a'.repeat(40), testAfterResult: { ok: false, at: new Date(now - 1000).toISOString(), sha: 's1', failingFiles: ['test/a.test.js'] } };
  assert.equal(mainRedReturn(r), true);
  assert.equal(redReturn(r), false, 'not a red the run\'s merges caused');
  assert.equal(anyRedReturn(r), true);
  assert.deepEqual(filesToProve([r], 'r', now), ['test/a.test.js'], 'the next run proves the failed file');
  assert.equal(mayClear(r, { repo: 'r', sha: 's2', ran: new Set(['test/a.test.js']), now }), true);
  assert.equal(openFixFor([{ ...r, redRun: { fixer: 'a' } }], 'r', ['test/a.test.js']), null, 'no session is named to fix main\'s red');
  assert.match(mainRedText(r), /Nothing to fix on your branch/);
  assert.equal(mainRedText({ outcome: 'test_after' }), '');
});

test('pickFixer and openFixFor', () => {
  const c = [{ id: '1', session: 'a', changed: ['test/wire.test.js'] }, { id: '2', session: 'b', changed: ['x.js'] }];
  assert.equal(pickFixer(c, ['test/wire.test.js']).fixer, 'a', 'its merge changed the failing test');
  assert.equal(pickFixer(c, ['test/none.test.js']).fixer, 'b', 'else the newest');
  assert.equal(pickFixer([], []), null);
  const x = { repo: 'r', state: 'returned_after_deploy', outcome: 'test_after', redRun: { fixer: 'a' }, testAfterResult: { ok: false, failingFiles: ['test/wire.test.js'] } };
  assert.equal(openFixFor([x], 'r', ['test/wire.test.js']).fixer, 'a');
  assert.equal(openFixFor([x], 'r', ['test/wire.test.js', 'test/new.test.js']), null);
  assert.equal(openFixFor([x], 'r', []), null);
});

test('a task reopen of a cleared return closes; the reopen of another request stays', async () => {
  const tasks = createTasks({ stateDir: tmp('red-tasks-') });
  const task = 'T-261130-abc123';
  tasks.reopen(task, { session: 's', request: 'int-a', cause: 'returned_after_deploy', detail: 'red' });
  tasks.reopen(task, { session: 's', request: 'int-b', cause: 'returned_after_deploy', detail: 'red' });
  tasks.lane({ id: 'int-a', task, session: 's', repo: 'r', state: 'deployed', clearedBy: { headId: 'int-c' } }, { state: 'deployed', final: true });
  assert.deepEqual(tasks.openReopens(task).map((o) => o.request), ['int-b']);
});

// Two sessions whose merges land in one red run: a lane whose test fails while `flag` exists
async function redPair({ alive = () => true, more = {} } = {}) {
  const w = makeWorld(), flag = path.join(tmp('red-flag-'), 'red'), gate = `${flag}.gate`, seen = `${flag}.also`;
  fs.writeFileSync(flag, '');
  const out = path.join(path.dirname(flag), 'summary'); fs.writeFileSync(out, SUMMARY);
  // green runs print the runner's line for whatever TEST_ALSO asked, unless `${flag}.old` plays a runner that ignores it
  const cmd = `echo "$TEST_ALSO" >> ${seen}; while [ ! -e ${gate} ]; do sleep 0.05; done; if [ -e ${flag} ]; then cat ${out}; exit 1; fi; if [ -n "$TEST_ALSO" ] && [ ! -e ${flag}.old ]; then echo "${ALSO_LINE} $TEST_ALSO"; fi`;
  const items = [], notices = [];
  let n = 0;
  const lane = createIntegrationLane({ stateDir: tmp('red-lane-'), config: { repos: { 'env-a': w.cfg({ deploy: { env: 'env-a', defaultScope: 'server' }, testAfter: cmd }) } },
    deploys: { request: async () => ({ id: `d${++n}` }), wait: async () => ({ ok: true, version: 'v' }) }, pollMs: 5, sleep: () => tick(1), testAfterDelayMs: 4000,   // both merges are deployed before the one run starts
    sessionAlive: async (s) => alive(s), managerItem: async (x) => { items.push(x); }, notify: (r, e) => { if (e?.final) notices.push(r); }, ...more });
  lane.start();
  w.branch('feat-a', { 'test/wire.test.js': 'a\n' });
  w.branch('feat-b', { 'b.js': 'b\n' });
  const a = lane.enqueue({ repo: 'env-a', branch: 'feat-a', session: 'sa', deploy: 'server' });
  const b = lane.enqueue({ repo: 'env-a', branch: 'feat-b', session: 'sb', deploy: 'server' });
  await until(() => [a, b].every((r) => lane.get(r.id).state === 'deployed'));
  fs.writeFileSync(gate, '');
  await until(() => [a, b].every((r) => lane.get(r.id).state === 'returned_after_deploy'));
  return { w, lane, a, b, flag, seen, items, notices };
}

test('one red run over two sessions: one is named to fix, the other is told to wait; a green run that ran the file clears both', async () => {
  const { w, lane, a, b, flag, seen, notices } = await redPair();
  const [xa, xb] = [lane.get(a.id), lane.get(b.id)];
  assert.equal(xa.redRun.fixer, 'sa', 'its merge changed the failing test');
  assert.equal(xb.redRun.fixer, 'sa');
  assert.deepEqual(xa.testAfterResult.failingFiles, ['test/wire.test.js']);
  assert.match(integrationText(xa), /You are named to fix this red test run.*told to wait: sb/);
  assert.match(integrationText(xa), /run integrate request again/);
  const waiter = integrationText(xb);
  assert.match(waiter, /Not yours to fix: sa is named to fix/);
  assert.match(waiter, /Do not wait on it/); assert.doesNotMatch(waiter, /STATUS: waiting/);
  assert.doesNotMatch(waiter, /fix forward|fix it on a new commit|returned to you/);
  assert.equal(waitsOnOther(xb), true); assert.equal(waitsOnOther(xa), false);

  fs.rmSync(flag);   // the fix: the next merge's run is green
  w.branch('feat-fix', { 'fix.js': 'f\n' });
  const f = lane.enqueue({ repo: 'env-a', branch: 'feat-fix', session: 'sa', deploy: 'server' });
  await until(() => [a, b].every((r) => lane.get(r.id).state === 'deployed') && lane.get(f.id)?.testAfterResult);
  assert.match(fs.readFileSync(seen, 'utf8'), /^test\/wire\.test\.js$/m, 'the next run was asked to run the failed file');
  const done = lane.get(b.id);
  assert.equal(done.outcome, 'test_after_cleared'); assert.equal(done.clearedBy.headId, f.id); assert.equal(done.reason, null);
  assert.equal(waitsOnOther(done), false);
  assert.match(integrationText(done), /marked landed.*test\/wire\.test\.js.*Nothing to request again/);
  assert.ok(notices.some((r) => r.id === b.id && r.outcome === 'test_after_cleared'), 'the waiting session is told');
  assert.match(describeAfterResult(done), new RegExp(`failed at .*marked landed|later run passed.*${f.id}.*marked landed`));
  lane.stop();
});

test('a green run that does not say it ran the failed file clears nothing', async () => {
  const { w, lane, a, b, flag } = await redPair();
  fs.writeFileSync(`${flag}.old`, ''); fs.rmSync(flag);
  w.branch('feat-fix', { 'fix.js': 'f\n' });
  const f = lane.enqueue({ repo: 'env-a', branch: 'feat-fix', session: 'sa', deploy: 'server' });
  await until(() => lane.get(f.id)?.testAfterResult);
  await tick(200);
  for (const r of [a, b]) assert.equal(lane.get(r.id).state, 'returned_after_deploy');
  lane.stop();
});

test('a reverted merge is not marked landed', async () => {
  const { w, lane, a, b, flag } = await redPair();
  fs.rmSync(flag);
  const sha = lane.get(b.id).mergeSha;
  w.branch('feat-undo', { 'undo.js': 'u\n' }, `Revert feat-b\n\nThis reverts commit ${sha}.`);
  const f = lane.enqueue({ repo: 'env-a', branch: 'feat-undo', session: 'sa', deploy: 'server' });
  await until(() => lane.get(f.id)?.testAfterResult && lane.get(a.id).state === 'deployed');
  await tick(200);
  assert.equal(lane.get(b.id).state, 'returned_after_deploy');
  lane.stop();
});

test('the fixer must be alive: with one live session it fixes; with none everyone is told to fix as before', async () => {
  const one = await redPair({ alive: (s) => s === 'sb' });
  assert.equal(one.lane.get(one.a.id).redRun.fixer, 'sb');
  one.lane.stop();
  const none = await redPair({ alive: () => false });
  assert.equal(none.lane.get(none.a.id).redRun, undefined);
  assert.match(integrationText(none.lane.get(none.a.id)), /fix it on a new commit/);
  none.lane.stop();
});

test('a fixer that is gone is told to the manager once', async () => {
  let up = true;
  const { lane, items } = await redPair({ alive: (s) => up || s !== 'sa' });
  await lane.sweepRedRuns();
  assert.equal(items.filter((x) => /red-run-stuck/.test(x.key)).length, 0, 'alive and young: nothing');
  up = false;
  await lane.sweepRedRuns(); await lane.sweepRedRuns();
  const stuck = items.filter((x) => /red-run-stuck/.test(x.key));
  assert.equal(stuck.length, 1);
  assert.match(stuck[0].body, /sa was named.*gone.*sb/);
  assert.ok(STUCK_AFTER_MS > 0);
  lane.stop();
});
