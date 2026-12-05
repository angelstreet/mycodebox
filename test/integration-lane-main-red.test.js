// Main red (owner 2026-11-30): a red lane run whose failing tests fail on the target alone is returned as `main_red` and queued
// again by the lane when the target moves; a branch's own failure is returned as before. Real throwaway repos, real node tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createIntegrationLane, failingFiles, pytestFailures, testFailure, baseTestCmd, baseWholeCmd, steppedCmd, failedStep, testCmd, MAIN_RED_MAX_MS, sandboxWorks } from '../integration-lane.js';
import { integrationText } from '../integration-notify.js';
import { git } from './helpers-git.js';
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
  // a repo that tests only after the deploy (ship first, test after) has no `test`: the command it runs there is the one that
  // re-runs the failing test files on the target alone (mycodebox, 2026-12-03)
  assert.equal(baseTestCmd({ test: null, testAfter: 'npm test' }), 'npm test --');
  assert.equal(baseTestCmd({ test: null, testAfter: 'npm ci && npm test' }), 'npm ci && npm test --');
  assert.equal(baseTestCmd({ test: null, testAfter: 'node --test t/*.test.js' }), null);
  assert.equal(baseTestCmd({ test: null }), null);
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
  const r = await go(lane, { branch: 'feat', session: 's1', note: 'n', task: 'T-261130-abc123' });
  assert.equal(r.state, 'returned', JSON.stringify(r.reason));
  assert.equal(r.outcome, 'main_red');
  assert.match(r.reason, /^main is red: the failing test \(main broke\) fails on main [0-9a-f]{12} without this branch/);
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
  assert.equal(r2.branch, 'feat'); assert.equal(r2.session, 's1'); assert.equal(r2.task, r.task, 'the retry keeps the task'); assert.equal(r.task, 'T-261130-abc123'); assert.equal(r2.mainRedOf, r.id); assert.equal(r2.by, 'lane');
  assert.equal(w.show('main', 'new.js'), 'x\n');
  await lane.idle(); lane.stop();
});

// a Mac / cloud request has no live session: when its id is lost, taskOf answers another one or none
for (const external of ['mac-test', 'cloud-test']) {
  test(`main red: the retry of an outside request (${external}) keeps its task and origin`, { skip: external.startsWith('cloud-') && !sandboxWorks() && 'no sandbox on this host' }, async () => {
    const w = makeWorld({ base: { 'broken': 'main is red\n' } });
    w.branch('feat', { 'new.js': 'x\n' });
    // a cloud branch's tests run sandboxed; it is not held for being cloud
    const lane = mk(w, SHELL, { mainRedPollMs: 3600e3, taskOf: () => 'T-261130-0ther0', managerSessions: () => ['manager'] });
    const r = await go(lane, { branch: 'feat', session: 'manager', external, task: 'T-261130-abc123', ...(external.startsWith('cloud-') ? { approvedBy: 'manager' } : {}) });
    assert.equal(r.outcome, 'main_red', r.reason);
    lane.stop();   // the retry stays queued
    pushMain(w, () => git(w.dev, 'rm', '-q', 'broken'));
    await lane.checkMainRed();
    const again = lane.get(lane.get(r.id).retriedAs);
    assert.deepEqual([again.task, again.origin, again.externalLabel], ['T-261130-abc123', 'external', external]);
  });
}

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

// The live mycodebox config has no baseTest: the default re-run goes through the real `npm test` (scripts/test-run.js), which must
// run exactly the files it is given. Were it to ignore them it would pick "changed vs main" on main alone, nothing, and no retry.
test('main red, live default: `npm ci && npm test` with no baseTest re-runs the failing files through scripts/test-run.js', async () => {
  const own = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const pkg = { name: 'demo', version: '1.0.0', type: 'module' };
  const w = makeWorld({ base: {
    'package.json': JSON.stringify({ ...pkg, scripts: { test: 'node scripts/test-run.js' } }),
    'package-lock.json': JSON.stringify({ name: pkg.name, version: pkg.version, lockfileVersion: 3, requires: true, packages: { '': { name: pkg.name, version: pkg.version } } }),
    'scripts/test-run.js': own('scripts/test-run.js'), 'scripts/test-blocking-stdio.js': own('scripts/test-blocking-stdio.js'), 'scripts/tmp-mark.js': own('scripts/tmp-mark.js'), 'scripts/is-entry.js': own('scripts/is-entry.js'),
    'test/health-watch.test.js': GREEN, 'VERSION.txt': '1\n' } });
  w.moveMain({ 'test/health-watch.test.js': RED }, 'main goes red');
  w.branch('feat', { 'test/own.test.js': GREEN });   // any added test also runs health-watch.test.js, as in the real incident
  const lane = createIntegrationLane({ stateDir: tmp('lane-state-'), config: { repos: { 'env-a': w.cfg({ test: 'npm ci --no-audit --no-fund && npm test' }) } },
    notify: () => {}, pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  lane.start();
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.outcome, 'main_red', `${r.reason}\n${r.tail}`);
  assert.deepEqual(r.mainRed.files, ['test/health-watch.test.js']);
  w.branch('fix', { 'test/health-watch.test.js': GREEN });
  assert.equal((await go(lane, { branch: 'fix' })).state, 'merged');
  const again = await until(() => lane.get(r.id).retriedAs);
  assert.ok(again);
  assert.equal((await lane.wait(again, 60000)).state, 'merged');
  await lane.idle(); lane.stop();
});

const VPT_CMD = 'bash scripts/docs/check_bug_ids.sh && echo merge-gate-ok && python3 -m pytest tests/backend_server/test_all_routes_import.py -q && python3 scripts/ci/lane_guards.py';

test('pytestFailures: only the short test summary, only test files of the tree; a script\'s own FAILED lines are not read', () => {
  const out = '....\nFAILED tests/x.py::noise - before the header\n===== short test summary info =====\nFAILED t/test_a.py::test_a[one two] - assert 1 == 2\nERROR t/test_b.py\nFAILED t/test_a.py::test_c - x - y\n1 failed, 1 error in 0.1s\n';
  assert.deepEqual(pytestFailures(out).map((f) => f.id), ['t/test_a.py::test_a[one two]', 't/test_b.py', 't/test_a.py::test_c']);
  assert.deepEqual(failingFiles(out), ['t/test_a.py', 't/test_b.py']);
  assert.deepEqual(testFailure(out).failing, pytestFailures(out).map((f) => f.id));
  // lane_guards.py output: it has already compared with the target, and prints no header
  assert.deepEqual(testFailure('lane_guards: this branch breaks 1 test(s)\nFAILED tests/shared/test_x.py::test_y\n').failing, []);
  for (const bad of ['FAILED docs index (scripts/gen_docs_index.py --check)', 'FAILED ../up.py::t', 'FAILED /abs/t.py::t', 'FAILED --co.py']) {
    assert.deepEqual(pytestFailures(`== short test summary info ==\nFAILED t/test_a.py::a\n${bad}\n`), [], bad);
  }
  assert.equal(baseTestCmd({ test: VPT_CMD }), 'python3 -m pytest -q -p no:cacheprovider');
  assert.equal(baseTestCmd({ test: 'python3 -m pytest tests -q' }), 'python3 -m pytest -q -p no:cacheprovider');
  assert.equal(baseTestCmd({ test: VPT_CMD, baseTest: false }), null);
  assert.equal(baseTestCmd({ test: 'echo python3 -m pytest' }), null);
});

const hasPytest = (() => { try { execFileSync('python3', ['-m', 'pytest', '--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

test('main red, pytest (VirtualPyTest): an import broken on main is main_red and retried; the branch\'s own failure is not', { skip: !hasPytest }, async () => {
  const OKPY = 'def test_routes_import():\n    pass\n';
  const w = makeWorld({ base: { 't/test_routes.py': OKPY, 'VERSION.txt': '1\n' } });
  w.moveMain({ 't/test_routes.py': `import no_such_module_on_main\n${OKPY}` }, 'main goes red (collection error)');
  w.branch('feat', { 'new.py': 'X = 1\n' });
  const lane = createIntegrationLane({ stateDir: tmp('lane-state-'), config: { repos: { 'env-a': w.cfg({ test: 'python3 -m pytest t -q -p no:cacheprovider' }) } },
    notify: () => {}, pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  lane.start();
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.outcome, 'main_red', `${r.reason}\n${r.tail}`);
  assert.deepEqual(r.failing, ['t/test_routes.py']);
  w.branch('fix', { 't/test_routes.py': OKPY });
  assert.equal((await go(lane, { branch: 'fix' })).state, 'merged');
  const again = await until(() => lane.get(r.id).retriedAs);
  assert.ok(again);
  assert.equal((await lane.wait(again, 60000)).state, 'merged');
  w.branch('mine', { 't/test_routes.py': 'def test_routes_import():\n    assert 1 == 2\n' });
  const m = await go(lane, { branch: 'mine' });
  assert.notEqual(m.outcome, 'main_red');
  assert.match(m.reason, /^tests red \(exit 1\): 1 failing: t\/test_routes\.py::test_routes_import/);
  w.branch('added', { 't/test_new.py': 'def test_new():\n    assert 0\n' });   // a failing test the target does not have
  const n = await go(lane, { branch: 'added' });
  assert.equal(n.state, 'returned'); assert.notEqual(n.outcome, 'main_red');
  await lane.idle(); lane.stop();
});

// The live virtualpytest entry (2026-11-30): baseTest is the whole compound test, ending in a script that takes no arguments.
test('main red, pytest with a whole-command baseTest: no file names are appended to it', { skip: !hasPytest }, async () => {
  const OKPY = 'def test_routes_import():\n    pass\n';
  const CMD = 'python3 -m pytest t -q -p no:cacheprovider && sh guards.sh';
  const w = makeWorld({ base: { 't/test_routes.py': OKPY, 'guards.sh': '[ $# -eq 0 ] || exit 2\n', 'VERSION.txt': '1\n' } });
  w.moveMain({ 't/test_routes.py': `import no_such_module_on_main\n${OKPY}` }, 'main goes red');
  w.branch('feat', { 'new.py': 'X = 1\n' });
  const lane = mk(w, { test: CMD, baseTest: CMD });
  const r = await go(lane, { branch: 'feat' });
  assert.equal(r.outcome, 'main_red', `${r.reason}\n${r.tail}`);
  assert.equal(r.mainRed.whole, true);
  w.branch('fix', { 't/test_routes.py': OKPY });
  assert.equal((await go(lane, { branch: 'fix' })).state, 'merged');
  const again = await until(() => lane.get(r.id).retriedAs);
  assert.ok(again);
  assert.equal((await lane.wait(again, 60000)).state, 'merged');
  // pytest names on both sides are still compared: a branch's own extra failure on a red main is not main_red
  w.moveMain({ 't/test_routes.py': `${OKPY}def test_main():\n    assert 0\n` }, 'main goes red again');
  w.branch('own', { 't/test_own.py': 'def test_own():\n    assert 0\n' });
  const o = await go(lane, { branch: 'own' });
  assert.equal(o.state, 'returned'); assert.notEqual(o.outcome, 'main_red', o.reason);
  await lane.idle(); lane.stop();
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

test('steppedCmd: only a plain && chain is marked; failedStep is the last marker printed', () => {
  assert.equal(steppedCmd('make a && make b'), "echo '[lane step 1]' && make a && echo '[lane step 2]' && make b");
  for (const c of ['make a', 'sh -c "a && b" && c', 'a || b && c', 'a; b && c', 'a | b && c', 'a & b && c', '(a && b) && c', 'a\nb && c', 'a > log && b', SH]) assert.equal(steppedCmd(c), c, c);
  assert.equal(failedStep('[lane step 1]\nx\n[lane step 2]\nboom\n'), 2);
  assert.equal(failedStep('no marker'), null);
  assert.equal(testCmd({ test: 'a && b', baseTest: 'a && b' }), steppedCmd('a && b'));
  assert.equal(testCmd({ test: 'a && b', baseTest: 'c && d' }), 'a && b', 'another baseTest: its steps are not this command\'s');
  assert.equal(testCmd({ test: 'a && b' }), 'a && b');
});

// A compound shell check like VirtualPyTest's: a branch broken at one step while main is broken at another is the branch's own.
for (const [name, mainBreaks, branchBreaks, mainRed] of [
  ['the branch fails an earlier step than the red main', 'b', 'a', false],
  ['the branch fails the same step as the red main', 'b', null, true],
]) {
  test(`main red, whole command by step: ${name}`, async () => {
    const CMD = 'sh a.sh && sh b.sh';
    const w = makeWorld({ base: { 'a.sh': 'true\n', 'b.sh': 'true\n', 'VERSION.txt': '1\n' } });
    w.moveMain({ [`${mainBreaks}.sh`]: 'exit 1\n' }, 'main goes red');
    w.branch('feat', branchBreaks ? { [`${branchBreaks}.sh`]: 'exit 1\n' } : { 'new.js': 'x\n' });
    const lane = mk(w, { test: CMD, baseTest: CMD });
    const r = await go(lane, { branch: 'feat' });
    assert.equal(r.state, 'returned');
    assert.equal(r.outcome === 'main_red', mainRed, `${r.reason}\n${r.tail}`);
    if (!mainRed) assert.match(r.reason, /^tests red/);
    await lane.idle(); lane.stop();
  });
}

test('main red: a returned branch that is already in the target is not queued again (no no-op request, no notice)', async () => {
  const w = makeWorld({ base: { 'broken': 'main is red\n' } });
  w.branch('feat', { 'new.js': 'x\n' });
  const lane = mk(w, SHELL, { mainRedPollMs: 3600e3 });
  const r = await go(lane, { branch: 'feat', session: 's1' });
  assert.equal(r.outcome, 'main_red', r.reason);
  lane.stop();
  // the branch reaches main outside the lane (a hand merge), together with the fix
  git(w.dev, 'rm', '-q', 'broken');
  git(w.dev, 'merge', '-q', '--no-edit', r.branchSha ? r.branchSha : 'feat');
  git(w.dev, 'push', '-q', 'origin', 'HEAD:main');
  const before = lane.list({ limit: 500 }).length;
  await lane.checkMainRed();
  assert.equal(lane.get(r.id).retriedAs, 'already-in-target');
  assert.equal(lane.list({ limit: 500 }).length, before, 'no new request was queued');
});
