// Main red (owner 2026-11-30): a red lane run whose failing tests fail on the target alone is returned as `main_red` and queued
// again by the lane when the target moves; a branch's own failure is returned as before. Real throwaway repos, real node tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationLane, failingFiles, baseTestCmd, baseWholeCmd, MAIN_RED_MAX_MS } from '../integration-lane.js';
import { integrationText } from '../integration-notify.js';
import { git } from './helpers-git.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const RED = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('main broke', () => { assert.equal(1, 2); });\n";
const GREEN = "import { test } from 'node:test';\ntest('main fine', () => {});\n";
const OWN = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('branch broke', () => { assert.equal(3, 4); });\n";
const cfg = { test: 'node --test --test-reporter=spec t/*.test.js', baseTest: 'node --test --test-reporter=spec' };

const mk = (w, c = cfg, extra = {}) => {
  const lane = createIntegrationLane({ stateDir: tmp('lane-state-'), config: { repos: { 'env-a': w.cfg(c) } }, notify: () => {},
    ...extra, pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  lane.start();
  return lane;
};
const go = (lane, input) => lane.wait(lane.enqueue({ repo: 'env-a', ...input }).id, 60000);
const until = async (fn, ms = 60000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) { const v = fn(); if (v) return v; } return null; };

test('failingFiles: the files of the failing block, relative, never outside the tree; baseTestCmd', () => {
  const out = 'ok\n✖ failing tests:\n\ntest at t/a.test.js:3:1\n✖ a (1ms)\ntest at /w/x/t/b.test.js:9:1\n✖ b (2ms)\ntest at ../up.test.js:1:1\ntest at t/a.test.js:7:1\n';
  assert.deepEqual(failingFiles(out, '/w/x'), ['t/a.test.js', 't/b.test.js']);
  assert.deepEqual(failingFiles('no block'), []);
  assert.equal(baseTestCmd({ test: 'npm test' }), 'npm test --');
  assert.equal(baseTestCmd({ test: 'npm ci --no-audit --no-fund && npm test' }), 'npm ci --no-audit --no-fund && npm test --');
  assert.equal(baseTestCmd({ test: 'make check' }), null);
  assert.equal(baseTestCmd({ test: 'npm test', baseTest: false }), null);
  assert.equal(baseTestCmd({ test: 'x', baseTest: 'y' }), 'y');
  assert.equal(baseWholeCmd({ test: 'make check' }), null, 'a whole base run only when the repo sets baseTest');
  assert.equal(baseWholeCmd({ test: 'make check', baseTest: 'make base' }), 'make base');
  assert.equal(baseWholeCmd({ test: 'make check', baseTest: false }), null);
});

test('main red: returned as main_red, not the branch\'s fault; queued again by itself once a lane merge moves main, then merged', async () => {
  const w = makeWorld();
  w.moveMain({ 't/red.test.js': RED }, 'main goes red');
  const redMain = w.main();
  w.branch('feat', { 'new.js': 'x\n' });
  const lane = mk(w);
  const r = await go(lane, { branch: 'feat', session: 's1', note: 'n' });
  assert.equal(r.state, 'returned', JSON.stringify(r.reason));
  assert.equal(r.outcome, 'main_red');
  assert.match(r.reason, /^main is red: the 1 failing test \(main broke\) fail on main [0-9a-f]{12} without this branch/);
  assert.equal(r.mainRed.targetSha, redMain); assert.deepEqual(r.mainRed.files, ['t/red.test.js']);
  assert.ok(r.steps.some((s) => s.name === 'base-test'), 'the failing files ran on main alone');
  assert.equal(w.main(), redMain, 'nothing merged');
  assert.equal(lane.get(r.id).retriedAs, undefined, 'main has not moved: nothing queued yet');

  // someone fixes main through the lane: that push queues feat again, with no rebase, force-push or request by its author
  w.branch('fix', { 't/red.test.js': GREEN });
  assert.equal((await go(lane, { branch: 'fix' })).state, 'merged');
  const again = await until(() => lane.get(r.id).retriedAs);
  assert.ok(again, 'feat queued again after main moved');
  const r2 = await lane.wait(again, 60000);
  assert.equal(r2.state, 'merged', JSON.stringify(r2.reason));
  assert.equal(r2.branch, 'feat'); assert.equal(r2.session, 's1'); assert.equal(r2.mainRedOf, r.id); assert.equal(r2.by, 'lane');
  assert.equal(w.show('main', 'new.js'), 'x\n');
  await lane.idle(); lane.stop();
});

test('own failure: a branch whose failing tests pass on main is returned as tests red, as before, and never queued again', async () => {
  const w = makeWorld();
  w.moveMain({ 't/red.test.js': RED }, 'main goes red');
  w.branch('feat', { 't/own.test.js': OWN });   // main is red too, but the branch adds a failure of its own
  w.branch('mine', { 't/own.test.js': OWN });
  const lane = mk(w);
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'returned');
  assert.notEqual(r.outcome, 'main_red');
  assert.match(r.reason, /^tests red \(exit 1\): 2 failing/);
  w.branch('fix', { 't/red.test.js': GREEN });
  assert.equal((await go(lane, { branch: 'fix' })).state, 'merged');
  const m = await go(lane, { branch: 'mine' });   // main green now: the branch's own failure alone
  assert.equal(m.state, 'returned'); assert.notEqual(m.outcome, 'main_red'); assert.match(m.reason, /^tests red \(exit 1\): 1 failing: branch broke/);
  await lane.idle();
  assert.equal(lane.get(r.id).retriedAs, undefined); assert.equal(lane.get(m.id).retriedAs, undefined);
  lane.stop();
});

test('main red: a later request of the same branch by its author wins; the lane does not queue a second one', async () => {
  const w = makeWorld();
  w.moveMain({ 't/red.test.js': RED }, 'main goes red');
  w.branch('feat', { 'new.js': 'x\n' });
  const lane = mk(w);
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.outcome, 'main_red');
  w.branch('fix', { 't/red.test.js': GREEN });
  const own = lane.enqueue({ repo: 'env-a', branch: 'feat' });   // the author re-requested before main moved
  assert.equal((await go(lane, { branch: 'fix' })).state, 'merged');
  assert.equal((await lane.wait(own.id, 60000)).state, 'merged');
  await lane.idle();
  assert.equal(lane.get(r.id).retriedAs, undefined);
  lane.stop();
});

// The tester's case (2026-11-30): a test command with no node failing block, and main fixed by a direct push, not a lane merge.
const SH = 'if [ -f broken ]; then echo "main is broken"; exit 1; fi; if [ -f own-bug ]; then echo "branch bug"; exit 1; fi';
const SHELL = { test: SH, baseTest: SH };
let pushes = 0;
const pushMain = (w, fn = () => { const f = `outside-${++pushes}.txt`; writeFileSync(join(w.dev, f), 'y\n'); git(w.dev, 'add', f); }) => { git(w.dev, 'checkout', '-q', 'main'); git(w.dev, 'pull', '-q', 'origin', 'main'); fn(); git(w.dev, 'commit', '-qm', 'outside push'); git(w.dev, 'push', '-q', 'origin', 'main'); };

test('main red, unnamed failures: the whole test command runs on main; a direct push to main (outside the lane) queues it again', async () => {
  const w = makeWorld({ base: { 'src.js': 'x\n', 'broken': 'main is red\n' } });
  w.branch('feat', { 'new.js': 'x\n' });
  const lane = mk(w, SHELL, { mainRedPollMs: 50 });
  const r = await go(lane, { branch: 'feat', session: 's1' });
  assert.equal(r.state, 'returned'); assert.equal(r.outcome, 'main_red', r.reason);
  assert.match(r.reason, /^main is red: the test command fails on main [0-9a-f]{12} without this branch/);
  assert.equal(r.mainRed.whole, true);
  pushMain(w, () => git(w.dev, 'rm', '-q', 'broken'));
  const again = await until(() => lane.get(r.id).retriedAs, 30000);
  assert.ok(again, 'queued again after a push outside the lane');
  const r2 = await lane.wait(again, 60000);
  assert.equal(r2.state, 'merged', JSON.stringify(r2.reason)); assert.equal(r2.by, 'lane'); assert.equal(r2.session, 's1');
  assert.equal(w.show('main', 'new.js'), 'x\n');
  await lane.idle(); lane.stop();
});

test('unnamed failures, main green: the branch\'s own failure is returned as tests red, never retried', async () => {
  const w = makeWorld({ base: { 'src.js': 'x\n' } });
  w.branch('feat', { 'own-bug': 'x\n' });
  const lane = mk(w, SHELL, { mainRedPollMs: 50 });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.state, 'returned'); assert.notEqual(r.outcome, 'main_red'); assert.match(r.reason, /^tests red/);
  pushMain(w, () => { writeFileSync(join(w.dev, 'other.txt'), 'y\n'); git(w.dev, 'add', 'other.txt'); });
  await new Promise((x) => setTimeout(x, 300));
  assert.equal(lane.get(r.id).retriedAs, undefined);
  await lane.idle(); lane.stop();
});

test('main stays red over many unrelated moves: every move retries (no count runs out), and the fix then merges it', async () => {
  const w = makeWorld({ base: { 'src.js': 'x\n', 'broken': 'main is red\n' } });
  w.branch('feat', { 'new.js': 'x\n' });
  const lane = mk(w, SHELL, { mainRedPollMs: 50 });
  let r = await go(lane, { branch: 'feat', session: 's1' });
  assert.equal(r.outcome, 'main_red');
  for (let i = 1; i <= 4; i++) {   // four unrelated pushes while main stays red
    pushMain(w);
    const id = await until(() => lane.get(r.id).retriedAs, 30000);
    assert.ok(id, `move ${i} queued it again`);
    r = await lane.wait(id, 60000);
    assert.equal(r.outcome, 'main_red', `retry ${i} found main still red`); assert.equal(r.mainRedRetry, i);
    assert.match(integrationText(r), /queues it again by itself when main moves/);
  }
  pushMain(w, () => git(w.dev, 'rm', '-q', 'broken'));
  const id = await until(() => lane.get(r.id).retriedAs, 30000);
  assert.equal((await lane.wait(id, 60000)).state, 'merged');
  await lane.idle(); lane.stop();
});

test('main red for longer than MAIN_RED_MAX_MS: the lane stops, restates the return and tells the session to request it again', async () => {
  const w = makeWorld({ base: { 'src.js': 'x\n', 'broken': 'main is red\n' } });
  w.branch('feat', { 'new.js': 'x\n' });
  let shift = 0; const events = [];
  const lane = createIntegrationLane({ stateDir: tmp('lane-state-'), config: { repos: { 'env-a': w.cfg(SHELL) } }, notify: (x, e) => events.push({ id: x.id, ...e }),
    now: () => Date.now() + shift, mainRedPollMs: 3600e3, pollMs: 1, sleep: () => new Promise((res) => setTimeout(res, 1)) });
  lane.start();
  const r = await go(lane, { branch: 'feat', session: 's1' });
  assert.equal(r.outcome, 'main_red');
  shift = MAIN_RED_MAX_MS + 60e3;
  await lane.checkMainRed();
  const s2 = lane.get(r.id);
  assert.equal(s2.state, 'returned'); assert.equal(s2.outcome, 'main_red_stopped'); assert.equal(s2.retriedAs, undefined);
  assert.match(s2.reason, /^main stayed red for 24 h .*stopped queueing it again; request it again once main is green/);
  assert.ok(events.some((e) => e.id === r.id && e.final && /main stayed red/.test(e.reason || '')), 'the session is woken with it');
  assert.match(integrationText(s2), /request it again once main is green/); assert.doesNotMatch(integrationText(s2), /queues it again by itself/);
  pushMain(w, () => git(w.dev, 'rm', '-q', 'broken'));
  await lane.checkMainRed();
  assert.equal(lane.get(r.id).retriedAs, undefined, 'a stopped chain is not queued again');
  await lane.idle(); lane.stop();
});

test('a manager-approved branch returned main_red is queued again with its approval, and merges', async () => {
  const w = makeWorld({ base: { 'src.js': 'x\n', 'broken': 'main is red\n' } });
  w.branch('infra', { 'scripts/update_core.sh': 'echo\n' });
  const lane = mk(w, SHELL, { mainRedPollMs: 50, managerSessions: () => ['manager'] });
  const r = await go(lane, { branch: 'infra', session: 'manager', approvedBy: 'manager' });
  assert.equal(r.outcome, 'main_red', r.reason); assert.equal(r.approvedBy, 'manager');
  pushMain(w, () => git(w.dev, 'rm', '-q', 'broken'));
  const id = await until(() => lane.get(r.id).retriedAs, 30000);
  const r2 = await lane.wait(id, 60000);
  assert.equal(r2.state, 'merged', JSON.stringify(r2.reason)); assert.equal(r2.approvedBy, 'manager'); assert.equal(r2.approvedSha, r.approvedSha);
  await lane.idle(); lane.stop();
});
