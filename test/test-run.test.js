import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { makeTmp } from '../scripts/tmp-mark.js';
import { BIG_RUN, KEPT, changedPaths, laneRun, select, slotsFor, ticket, endLeftovers, leftoversOf, pluginsOf, allPlugins, findClaude, runPlugins, concurrencyOf, slowestFiles, slowestLine, SLOWEST_LINE } from '../scripts/test-run.js';
import { tmp } from './helpers-tmp.js';

const all = ['test/a.test.js', 'test/b.test.js', 'test/c.test.js'];
const src = { 'test/a.test.js': "import x from '../lane.js';", 'test/b.test.js': "readFileSync('docs/USAGE.md')", 'test/c.test.js': '', 'lane.js': 'export const x = 1;', 'docs/USAGE.md': '# usage' };
// A file that is not there reads as an error, like the real reader (the selection asks what exists).
const read = (t) => { const s = src[t]; if (s === undefined) throw new Error(`no such file: ${t}`); return s; };

test('select: changed tests plus the tests that use a changed file', () => {
  assert.deepEqual(select(['lane.js'], all, read), { files: ['test/a.test.js'] });
  assert.deepEqual(select(['docs/USAGE.md', 'test/c.test.js'], all, read), { files: ['test/b.test.js', 'test/c.test.js'] });
  assert.deepEqual(select(['README.md'], all, read), { files: [] });
});

test('select: a test that only names a file is not a test of it (owner 2026-12-03)', () => {
  const files = {
    'test/a.test.js': "import x from '../lane.js';",                       // imports it
    'test/b.test.js': "const cmd = 'node lane.js';",                        // a fixture: the name in a command line
    'test/c.test.js': "// lane.js holds the lane",                          // a comment
    'lane.js': 'export const x = 1;',
  };
  const pick = (t) => select(['lane.js'], ['test/a.test.js', 'test/b.test.js', 'test/c.test.js'], (f) => { const s = files[f]; if (s === undefined) throw new Error('no such file'); return s; }).files;
  assert.deepEqual(pick(), ['test/a.test.js'], 'only the test that imports it');
});

test('select: the name of another file does not carry a changed file (manager.json is not manager.js)', () => {
  const files = {
    'test/a.test.js': "writeFileSync(join(dir, 'manager.json'), '{}');",   // a config file, not the module
    'test/b.test.js': "import { x } from '../manager.js';",                // the module
    'manager.js': 'export const x = 1;',
  };
  const pick = (t) => select(['manager.js'], ['test/a.test.js', 'test/b.test.js'], (f) => { const s = files[f]; if (s === undefined) throw new Error('no such file'); return s; }).files;
  assert.deepEqual(pick(), ['test/b.test.js']);
});

test('select: a test that reaches a file through its helper is a test of it', () => {
  const files = {
    'test/a.test.js': "import { start } from './helpers/boot.js';",       // through a helper
    'test/b.test.js': "import { x } from '../lane.js';",
    'test/helpers/boot.js': "import '../../lane.js';",   // the helper is one folder deeper
    'lane.js': 'export const x = 1;',
  };
  const list = ['test/a.test.js', 'test/b.test.js'];
  const pick = (t) => select(['lane.js'], list, (f) => { const s = files[f]; if (s === undefined) throw new Error('no such file'); return s; }).files;
  assert.deepEqual(pick(), ['test/a.test.js', 'test/b.test.js']);
});

test('select: a test that starts the server is a test of the server', () => {
  const files = {
    'test/a.test.js': "spawn(process.execPath, ['server.js'], { cwd: ROOT });",
    'test/b.test.js': "spawn(process.execPath, ['server.js'], { cwd: ROOT });",
    'server.js': "import './push.js';",
    'push.js': 'export const push = 1;',
  };
  const list = ['test/a.test.js', 'test/b.test.js'];
  const readFiles = (f) => { const s = files[f]; if (s === undefined) throw new Error('no such file'); return s; };
  assert.deepEqual(select(['server.js'], list, readFiles).files, ['test/a.test.js', 'test/b.test.js']);
  // what the server imports directly comes with it
  assert.deepEqual(select(['push.js'], list, readFiles).files, ['test/a.test.js', 'test/b.test.js']);
});

test('the durations of the test files: the ten slowest, from the junit report (owner 2026-12-03)', () => {
  const xml = ['<testsuites>',
    '<testcase name="a" time="27.5" classname="test" file="/repo/test/slow.test.js"/>',
    '<testcase name="b" time="2.5" classname="test" file="/repo/test/slow.test.js"/>',
    '<testcase name="c" time="1.25" classname="test" file="/repo/test/quick.test.js"/>',
    '</testsuites>'].join('\n');
  const slow = slowestFiles(xml);
  assert.deepEqual(slow, [{ file: 'test/slow.test.js', ms: 30000 }, { file: 'test/quick.test.js', ms: 1250 }]);
  assert.equal(slowestLine(slow), `${SLOWEST_LINE} test/slow.test.js (30.0 s), test/quick.test.js (1.3 s)`);
  assert.deepEqual(slowestFiles(''), [], 'no report, no durations');
  assert.deepEqual(slowestFiles(xml, 1), [{ file: 'test/slow.test.js', ms: 30000 }], 'only the slowest one');
});

test('concurrency: the default is 3, TEST_CONCURRENCY sets it for one run, out of range is ignored', () => {
  assert.equal(concurrencyOf({}), 3);
  assert.equal(concurrencyOf({ TEST_CONCURRENCY: '5' }), 5);
  assert.equal(concurrencyOf({ TEST_CONCURRENCY: '5.7' }), 5);
  assert.equal(concurrencyOf({ TEST_CONCURRENCY: '0' }), 3);
  assert.equal(concurrencyOf({ TEST_CONCURRENCY: '99' }), 3);
  assert.equal(concurrencyOf({ TEST_CONCURRENCY: 'x' }), 3);
});

test('select: an added or changed test file also runs the temp folder prefix check', () => {
  const check = 'test/health-watch.test.js', list = [...all, check];
  assert.deepEqual(select(['test/c.test.js'], list, (t) => src[t] || ''), { files: ['test/c.test.js', check] });
  assert.deepEqual(select([check], list, (t) => src[t] || ''), { files: [check] });
  // no test file in the change (a deleted one is not in the list): nothing extra
  assert.deepEqual(select(['lane.js', 'test/gone.test.js'], list, (t) => src[t] || ''), { files: ['test/a.test.js'] });
  assert.ok(readdirSync(new URL('.', import.meta.url)).includes(path.basename(check)), 'the check file exists under this name');
});

test('select: every changed-only run runs the tmux cleanup check, whatever changed', () => {
  const check = 'test/tmux-reap-guard.test.js', list = [...all, check];
  for (const changed of [[], ['README.md'], ['lane.js'], ['test/c.test.js'], [check]]) {
    assert.ok(select(changed, list, (t) => src[t] || '').files.includes(check), JSON.stringify(changed));
  }
  assert.ok(readdirSync(new URL('.', import.meta.url)).includes(path.basename(check)), 'the check file exists under this name');
});

test('select: lockfile, package.json, helpers and fixtures, or an unknown diff mean the full suite', () => {
  for (const f of ['package.json', 'package-lock.json', 'test/helpers-git.js', 'test/fixtures/x.json']) assert.ok(select([f], all, read).full, f);
  assert.ok(select(null, all, read).full);
});

test('select: a browser test file selects the tests that reach it, also through another browser file', () => {
  const browser = ['test/browser/zz_server.py', 'test/browser/zz_page.py', 'test/browser/zz_gate.py'];
  const files = {
    'test/a.test.js': "runBrowser('zz_page.py')", 'test/b.test.js': "runBrowser('zz_gate.py')", 'test/c.test.js': '',
    'test/browser/zz_server.py': 'def start(): pass', 'test/browser/zz_page.py': 'from zz_server import start', 'test/browser/zz_gate.py': 'import os, zz_server',
  };
  const pick = (f, over = {}, list = browser) => select([f].flat(), all, (t) => ({ ...files, ...over })[t], list);
  assert.deepEqual(pick('test/browser/zz_page.py'), { files: ['test/a.test.js'] });
  assert.deepEqual(pick('test/browser/zz_server.py'), { files: ['test/a.test.js', 'test/b.test.js'] }, 'named by no test, imported by two scripts');
  // two steps up: base <- server <- the scripts
  assert.deepEqual(pick('test/browser/zz_base.py', { 'test/browser/zz_base.py': '', 'test/browser/zz_server.py': 'from zz_base import x' }, [...browser, 'test/browser/zz_base.py']),
    { files: ['test/a.test.js', 'test/b.test.js'] });
  assert.deepEqual(pick(['test/browser/zz_gate.py', 'test/c.test.js']), { files: ['test/b.test.js', 'test/c.test.js'] });
});

test('select: a browser change that cannot be followed means the full suite', () => {
  const browser = ['test/browser/zz_server.py', 'test/browser/zz_page.py', 'test/browser/zz_orphan.py'];
  const files = { 'test/a.test.js': "runBrowser('zz_page.py') // and long_orphan.py", 'test/b.test.js': '', 'test/c.test.js': '', 'test/browser/zz_server.py': '', 'test/browser/zz_page.py': 'import zz_server', 'test/browser/zz_orphan.py': 'import zz_server' };
  const full = (f, list = browser) => select([f], all, (t) => files[t], list).full;
  assert.ok(full('test/browser/zz_gone.py'), 'deleted or renamed away');
  assert.ok(full('test/browser/zz_orphan.py'), 'no test reaches it');
  assert.ok(full('test/browser/zz_server.py'), 'one of its users is reached by no test');
  assert.ok(full('test/browser/page.html'), 'not Python');
  assert.ok(full('test/browser/sub/zz_page.py'), 'a sub-folder');
  assert.ok(full('test/helpers/browser-python.js'), 'the shared JS helper');
  assert.ok(select(['test/browser/zz_page.py', 'package.json'], all, (t) => files[t], browser).full, 'another change that needs everything');
  assert.ok(full('test/browser/zz_page.py', []), 'no list of browser files');
});

test('select: every browser file of this repo is reached by some test, without the full suite', () => {
  const root = new URL('..', import.meta.url);
  const real = readdirSync(new URL('test/', root)).filter((f) => f.endsWith('.test.js')).map((f) => `test/${f}`);
  const browser = readdirSync(new URL('test/browser/', root)).filter((f) => f.endsWith('.py')).map((f) => `test/browser/${f}`);
  assert.ok(browser.length);
  for (const f of browser) {
    const s = select([f], real, (t) => readFileSync(new URL(t, root), 'utf8'), browser);
    assert.ok(s.files?.length && s.files.length < 10, `${f}: ${s.full || s.files.length}`);
  }
});

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const held = (dir) => readdirSync(dir).filter((f) => f.startsWith('slot-')).sort();

test('ticket: the last slot is the lane\'s, every other run shares the rest', () => {
  assert.deepEqual(slotsFor(2, false), [0]);
  assert.deepEqual(slotsFor(2, true), [1, 0], 'its own first, so the shared one stays free');
  assert.deepEqual(slotsFor(4, false), [0, 1, 2]);
  assert.deepEqual(slotsFor(1, false), [0], 'one slot: nothing to reserve (the run while queued sets TEST_SLOTS=1)');
  assert.deepEqual(slotsFor(1, true), [0]);
});

test('ticket: a session run holding its ticket never delays the lane; a second session run waits', async () => {
  const dir = tmp('slots-');
  const quiet = () => {};
  const session = await ticket({ dir, slots: 2, log: quiet });
  let got = false; const logs = [];
  const second = ticket({ dir, slots: 2, log: (m) => logs.push(m), pollMs: 20 }).then((r) => { got = true; return r; });
  await pause(80);
  assert.equal(got, false, 'the free slot is kept for the lane'); assert.deepEqual(held(dir), ['slot-0']);
  assert.equal(logs.length, 1); assert.match(logs[0], /1 of 2 this run may take is in use \(one is kept for the integration lane\)/);
  const laneLogs = [];
  const lane = await ticket({ dir, slots: 2, lane: true, log: (m) => laneLogs.push(m) });
  assert.deepEqual(laneLogs, [], 'no wait'); assert.deepEqual(held(dir), ['slot-0', 'slot-1'], 'two big runs, never a third');
  lane(); await pause(60);
  assert.equal(got, false, 'a freed lane slot stays the lane\'s');
  session(); (await second)();
  assert.match(logs[1], /got a ticket after \d+ s/);
});

test('ticket: the lane takes the shared slot when its own is held, waits when both are, and gets the next free one first', async () => {
  const dir = tmp('slots-');
  const quiet = () => {};
  writeFileSync(path.join(dir, 'slot-1'), String(process.pid));   // a checkout older than the reservation
  const shared = await ticket({ dir, slots: 2, lane: true, log: quiet });
  assert.deepEqual(held(dir), ['slot-0', 'slot-1']);
  const order = [];
  const waiting = ticket({ dir, slots: 2, log: quiet, pollMs: 2000 }).then((r) => { order.push('session'); return r; });
  await pause(30);
  const lane = ticket({ dir, slots: 2, lane: true, log: quiet, pollMs: 20 }).then((r) => { order.push('lane'); return r; });
  await pause(60);
  assert.deepEqual(order, [], 'both slots taken: the cap holds for the lane too');
  shared(); const release = await lane;
  assert.deepEqual(order, ['lane']);
  release(); (await waiting)();
});

test('ticket: a lane run that had the shared slot marks the kept one when it is free, and never over a holder', async () => {
  const dir = tmp('slots-');
  const quiet = () => {};
  const kept = path.join(dir, 'slot-1');
  writeFileSync(kept, String(process.pid));                       // a checkout older than the reservation
  const during = await ticket({ dir, slots: 2, lane: true, log: quiet });
  during();
  assert.equal(readFileSync(kept, 'utf8'), String(process.pid), 'its holder keeps it');
  const next = await ticket({ dir, slots: 2, lane: true, log: quiet });
  rmSync(kept);                                                    // the older run ends while the lane tests
  next();
  assert.deepEqual([held(dir), readFileSync(kept, 'utf8')], [['slot-1'], KEPT]);
});

// 2026-11-30: a checkout without the reservation took the lane's slot between two lane runs, and the next one waited again.
test('ticket: between two lane runs the kept slot is marked so that an older checkout leaves it alone', async () => {
  const dir = tmp('slots-');
  const quiet = () => {};
  const f = path.join(dir, 'slot-1');
  (await ticket({ dir, slots: 2, lane: true, log: quiet }))();
  assert.equal(readFileSync(f, 'utf8'), KEPT);
  assert.equal(Number(readFileSync(f, 'utf8')) || 0, 0, 'the older script reads no pid: neither free (the file exists) nor a dead holder');
  const logs = [];
  const again = await ticket({ dir, slots: 2, lane: true, log: (m) => logs.push(m) });
  assert.deepEqual([logs, readFileSync(f, 'utf8'), held(dir)], [[], String(process.pid), ['slot-1']]);
  again();
  assert.equal(readFileSync(f, 'utf8'), KEPT);
  const session = await ticket({ dir, slots: 2, log: quiet });
  assert.equal(readFileSync(path.join(dir, 'slot-0'), 'utf8'), String(process.pid));
  assert.equal(readFileSync(f, 'utf8'), KEPT, 'a session run does not take it');
  session();
  assert.deepEqual(held(dir), ['slot-1']);
  const one = tmp('slots-');
  (await ticket({ dir: one, slots: 1, lane: true, log: quiet }))();
  assert.deepEqual(held(one), [], 'a single slot is shared: never kept');
});

// 2026-11-30: with no order, whoever polled first after a slot was freed took it, and one run waited 2 h while later ones got in.
test('ticket: waiting runs get the freed slot in the order they came, a newcomer does not pass them', async () => {
  const dir = makeTmp('test-run-queue-');
  const quiet = () => {};
  const holder = await ticket({ dir, slots: 2, log: quiet });
  const order = [];
  const take = (name, pollMs) => ticket({ dir, slots: 2, log: quiet, pollMs }).then((release) => { order.push(name); release(); });
  const first = take('first', 150);
  await new Promise((r) => setTimeout(r, 20));
  const second = take('second', 5);
  await new Promise((r) => setTimeout(r, 20));
  holder();
  const newcomer = take('newcomer', 5);
  await Promise.all([first, second, newcomer]);
  assert.deepEqual(order, ['first', 'second', 'newcomer']);
  assert.deepEqual(readdirSync(dir), [], 'nobody leaves a place in the queue behind');
});

test('ticket: the place of a run that died waiting is dropped, and the lane takes no place', async () => {
  const dir = makeTmp('test-run-queue-');
  const quiet = () => {};
  const dead = path.join(dir, 'wait-000000000000001-999999999');
  writeFileSync(dead, '');
  const session = await ticket({ dir, slots: 2, log: quiet, pollMs: 5 });
  assert.equal(existsSync(dead), false);
  writeFileSync(path.join(dir, `wait-000000000000002-${process.pid}`), '');   // a session still waiting
  (await ticket({ dir, slots: 2, lane: true, log: quiet, pollMs: 5 }))();
  session();
});

test('ticket: a dead holder is taken over', async () => {
  const dir = tmp('slots-');
  const quiet = () => {};
  writeFileSync(path.join(dir, 'slot-0'), '999999999'); writeFileSync(path.join(dir, 'slot-1'), '999999998');   // dead pids
  const r4 = await ticket({ dir, slots: 2, pid: process.pid, log: quiet, pollMs: 20 });
  assert.equal(readFileSync(path.join(dir, 'slot-0'), 'utf8'), String(process.pid));
  r4(); assert.equal(existsSync(path.join(dir, 'slot-0')), false);
});

test('the lane turn is known by TEST_LANE or, until the lane server has restarted, by its state dir; a queued run is not it', () => {
  assert.ok(laneRun({ TEST_LANE: '1' }));
  assert.ok(laneRun({ GHOSTY_STATE_DIR: '/x/integration/tmp/int-1a2b3c' }));
  assert.ok(laneRun({ GHOSTY_STATE_DIR: '/x/integration/tmp/int-1a2b3c-b2' }));
  assert.ok(!laneRun({ GHOSTY_STATE_DIR: '/x/integration/tmp/int-1a2b3c-t' }));
  assert.ok(!laneRun({ GHOSTY_STATE_DIR: '/tmp/ghosty-test-abc' }));
  assert.ok(!laneRun({}));
});

test('TEST_LANE=1 gives a big run the lane ticket, and the tests it starts do not inherit it', { timeout: 120000 }, async () => {
  const slots = tmp('slots-');
  writeFileSync(path.join(slots, 'slot-0'), String(process.pid));   // a session's big run
  const d = tmp('big-run-');
  const files = Array.from({ length: BIG_RUN }, (_, i) => path.join(d, `t${i}.test.js`));
  for (const f of files) writeFileSync(f, "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('x', () => assert.equal(process.env.TEST_LANE, undefined));\n");
  const env = { ...process.env, TEST_SLOT_DIR: slots }; delete env.NODE_TEST_CONTEXT; delete env.TEST_SLOTS; delete env.TEST_LANE; delete env.GHOSTY_STATE_DIR;   // either would make the "other" run the lane's inside a lane test
  const start = (extra) => {
    const child = spawn(process.execPath, [new URL('../scripts/test-run.js', import.meta.url).pathname, ...files], { env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'inherit'] });
    const run = { child, out: '', exited: new Promise((r) => child.on('close', r)) };
    child.stdout.setEncoding('utf8'); child.stdout.on('data', (s) => { run.out += s; });
    return run;
  };
  const lane = start({ TEST_LANE: '1' });
  assert.equal(await lane.exited, 0, lane.out);
  assert.doesNotMatch(lane.out, /waiting for a ticket/);
  assert.match(lane.out, new RegExp(`ℹ pass ${BIG_RUN}\n`));
  const other = start({});
  const end = Date.now() + 30000;
  while (!/waiting for a ticket/.test(other.out) && Date.now() < end) await pause(50);
  assert.match(other.out, /waiting for a ticket/);
  assert.doesNotMatch(other.out, /ℹ pass/);
  other.child.kill('SIGKILL'); await other.exited;
});

test('changed paths: during an uncommitted merge of main only the branch\'s own change counts; another merge hides nothing', () => {
  const d = tmp('slow-pipe-');
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: d, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (file, text = file) => { writeFileSync(path.join(d, file), `${text}\n`); git('add', file); git('commit', '-q', '-m', file); return git('rev-parse', 'HEAD'); };
  const changed = (env = {}) => changedPaths(d, env).changed.sort();
  git('init', '-q', '-b', 'main');
  const start = commit('start.js');
  git('checkout', '-q', '-b', 'work'); commit('mine.js');
  git('checkout', '-q', 'main'); const main = commit('theirs.js');
  git('update-ref', 'refs/remotes/origin/main', main);
  git('checkout', '-q', 'work');
  assert.deepEqual(changed(), ['mine.js']);
  git('merge', '-q', '--no-ff', '--no-commit', 'main');
  assert.deepEqual(changed(), ['mine.js'], 'what main brings in is not the branch\'s change');
  assert.equal(changedPaths(d, {}).base, main.slice(0, 8));
  assert.deepEqual(changed({ V2_BASE_SHA: start }), ['mine.js', 'theirs.js'], 'a base the lane names still wins');
  git('commit', '-q', '-m', 'merge main');
  assert.deepEqual(changed(), ['mine.js']);
  git('checkout', '-q', '-b', 'side', start); commit('side.js');
  git('checkout', '-q', 'work');
  git('merge', '-q', '--no-ff', '--no-commit', 'side');
  assert.deepEqual(changed(), ['mine.js', 'side.js'], 'a branch that is not on main is still tested');
});

test('the scope is repeated under the totals in their ℹ form', async () => {
  const { scopeLine } = await import('../scripts/test-run.js');
  assert.equal(scopeLine('50 of 330 test files (changed-only vs abc)'), 'ℹ scope 50 of 330 test files (changed-only vs abc)');
});

test('a red run read through a slow pipe still ends with every failing name and the totals', async () => {
  const d = tmp('slow-pipe-');
  const file = path.join(d, 'x.test.js');
  writeFileSync(file, "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n"
    + "for (let i = 0; i < 3000; i++) test(`passing case ${i} ${'x'.repeat(60)}`, () => {});\ntest('the one that fails', () => assert.equal(1, 2));\n");
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;   // else the inner runner reports to this one
  const child = spawn(process.execPath, [new URL('../scripts/test-run.js', import.meta.url).pathname, file], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = new Promise((r) => child.on('close', r));
  let out = '';
  child.stdout.setEncoding('utf8');
  await new Promise((r) => setTimeout(r, 6000));   // nobody reads while the run writes and ends
  child.stdout.on('data', (s) => { out += s; });
  assert.equal(await exited, 1);
  assert.equal(out.match(/✔ passing case /g)?.length, 3000, 'no result lost between the test file and the runner');
  assert.match(out, /✖ failing tests:[\s\S]*the one that fails/);
  assert.match(out, /ℹ fail 1\n/);
  assert.match(out, /ℹ scope 1 of \d+ test files \(files given\)\n$/);
});

test('a run ends what its tests left behind, and nothing that only names its folder', { skip: process.platform !== 'linux' && 'needs /proc' }, async (t) => {
  const dir = tmp('left-'), other = tmp('left-other-');
  const idle = (opts, ...argv) => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', ...argv], { stdio: 'ignore', detached: true, ...opts });
  const byEnv = idle({ cwd: other, env: { ...process.env, TMPDIR: dir } });
  const byCwd = idle({ cwd: dir, env: { ...process.env, TMPDIR: other } });
  const bystander = idle({ cwd: other, env: { ...process.env, TMPDIR: dir + '-sibling' } }, dir + '/test-run.out');
  const all = [byEnv, byCwd, bystander];
  t.after(() => all.forEach((c) => { try { c.kill('SIGKILL'); } catch { /* gone */ } }));
  await Promise.all(all.map((c) => new Promise((r) => c.once('spawn', r))));
  assert.deepEqual(leftoversOf(dir).sort(), [byEnv.pid, byCwd.pid].sort());
  const ended = [byEnv, byCwd].map((c) => new Promise((r) => c.once('exit', r)));
  assert.equal(await endLeftovers(dir, { graceMs: 100 }), 2);
  await Promise.all(ended);
  assert.deepEqual(leftoversOf(dir), []);
  assert.equal(bystander.exitCode, null);
  assert.equal(bystander.signalCode, null);
});

// A claude stand-in: says how it was called, and fails when the plugin folder holds a file named `red`.
const fakeClaude = (dir) => {
  const bin = path.join(dir, 'claude');
  writeFileSync(bin, '#!/bin/sh\necho "fake claude $* in $(pwd)"\n[ ! -e "$3/red" ] || { echo "(fail) a slow one"; exit 1; }\n', { mode: 0o755 });
  return bin;
};

test('plugins: a left process that holds the output pipe, or a child deaf to the cut, delays the runner only briefly', { timeout: 30000, skip: !existsSync('/proc') && 'no /proc' }, async () => {
  for (const cutIt of [false, true]) {
    const dir = tmp('slow-pipe-'), swept = tmp('slow-pipe-'), bin = path.join(dir, 'claude'), pid = path.join(dir, 'pid');
    // the left process never ends by itself in the life of this test; with a cut, the fake claude also ignores SIGTERM
    writeFileSync(bin, `#!/usr/bin/env node
const { spawn } = require('node:child_process');
const left = spawn('sleep', ['300'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
require('node:fs').writeFileSync(${JSON.stringify(pid)}, String(left.pid));
left.unref();
console.log('last words');
${cutIt ? "process.on('SIGTERM', () => {}); console.log('deaf'); setInterval(() => {}, 1000);" : ''}
`, { mode: 0o755 });
    let said = '';
    const stop = new AbortController();
    const out = { write: (s) => { said += s; if (cutIt && said.includes('deaf')) stop.abort(); } };
    const at = Date.now();
    try {
      const code = await runPlugins(dir, ['claude-plugin/one'], { env: { ...process.env, CLAUDE_BIN: bin, TMPDIR: swept }, out, drainMs: 500, signal: stop.signal });
      assert.equal(code, cutIt ? 1 : 0, said);
      assert.ok(Date.now() - at < 15000, `waited ${Date.now() - at} ms`);
      assert.match(said, /last words/);
      if (cutIt) assert.match(said, /ended by SIGKILL/);
      // the runner goes on to its sweep, which finds the holder by its TMPDIR
      const holder = Number(readFileSync(pid, 'utf8'));
      assert.ok(leftoversOf(swept).includes(holder), 'the sweep sees the holder');
      await endLeftovers(swept, { graceMs: 200 });
      assert.ok(!leftoversOf(swept).includes(holder), 'the sweep ends the holder');
    } finally {
      try { process.kill(Number(readFileSync(pid, 'utf8')), 'SIGKILL'); } catch {}
    }
  }
});

test('plugins: only a changed plugin folder with tests of its own is picked, once', () => {
  const d = tmp('slow-pipe-');
  for (const f of ['claude-plugin/one/hooks/a.ts', 'claude-plugin/one/one.test.ts', 'claude-plugin/bare/x.ts']) { mkdirSync(path.join(d, path.dirname(f)), { recursive: true }); writeFileSync(path.join(d, f), ''); }
  assert.deepEqual(pluginsOf(['claude-plugin/one/hooks/a.ts', 'claude-plugin/one/gone.ts', 'claude-plugin/bare/x.ts', 'claude-plugin/removed/y.ts', 'server.js', 'claude-plugin/README.md'], d), ['claude-plugin/one']);
  assert.deepEqual(pluginsOf(['reporter.js'], d), []);
  assert.deepEqual(pluginsOf(null, d), []);
  assert.deepEqual(allPlugins(d), ['claude-plugin/one']);
  assert.deepEqual(allPlugins(path.join(d, 'claude-plugin/bare')), []);
  assert.deepEqual(pluginsOf(['claude-plugin/ghosty-reporter/hooks/register.ts'], new URL('..', import.meta.url).pathname), ['claude-plugin/ghosty-reporter']);
});

test('plugins: claude is found on PATH or in ~/.local/bin; without it the lane fails and any other run says it skipped', async () => {
  const home = tmp('slow-pipe-'), local = path.join(home, '.local/bin'), onPath = tmp('slow-pipe-');
  mkdirSync(local, { recursive: true });
  assert.equal(findClaude({ PATH: onPath, HOME: home }), null);
  const installed = fakeClaude(local);
  assert.equal(findClaude({ PATH: onPath, HOME: home }), installed, 'the lane service PATH lacks this folder');
  const first = fakeClaude(onPath);
  assert.equal(findClaude({ PATH: onPath, HOME: home }), first);
  assert.equal(findClaude({ CLAUDE_BIN: path.join(home, 'nope'), PATH: onPath }), null);
  let said = '';
  const out = { write: (s) => { said += s; } };
  assert.equal(await runPlugins(home, ['claude-plugin/one'], { env: { PATH: '' }, out }), 0);
  assert.match(said, /SKIPPED, not checked: no claude command/);
  said = '';
  assert.equal(await runPlugins(home, ['claude-plugin/one'], { env: { PATH: '' }, lane: true, out }), 1);
  assert.match(said, /cannot run: no claude command/);
});

test('npm test runs the plugin tests when a plugin file changes, also with no node test picked, and a red one fails the run', () => {
  const d = tmp('slow-pipe-');
  const put = (f, text = '') => { mkdirSync(path.join(d, path.dirname(f)), { recursive: true }); writeFileSync(path.join(d, f), text); };
  for (const f of ['test-run.js', 'test-blocking-stdio.js', 'tmp-mark.js', 'is-entry.js']) put(`scripts/${f}`, readFileSync(new URL(`../scripts/${f}`, import.meta.url), 'utf8'));
  put('package.json', '{"type":"module"}');
  put('test/none.test.js');
  put('claude-plugin/one/one.test.ts');
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: d, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-q', '-m', 'start');
  const bin = fakeClaude(tmp('slow-pipe-'));
  const env = { ...process.env, CLAUDE_BIN: bin, V2_BASE_SHA: git('rev-parse', 'HEAD') }; delete env.NODE_TEST_CONTEXT; delete env.TEST_SCOPE;
  const run = () => spawnSync(process.execPath, [path.join(d, 'scripts/test-run.js')], { env, encoding: 'utf8' });
  const quiet = run();
  assert.equal(quiet.status, 0, quiet.stdout);
  assert.doesNotMatch(quiet.stdout, /plugin/);
  put('claude-plugin/one/hooks.ts', 'changed');
  const green = run();
  assert.equal(green.status, 0, green.stdout);
  assert.match(green.stdout, /0 of 1 test files .* \+ plugin tests of claude-plugin\/one/);
  assert.match(green.stdout, /fake claude plugin test claude-plugin\/one in /);
  put('claude-plugin/one/red');
  const red = run();
  assert.equal(red.status, 1, red.stdout);
  assert.match(red.stdout, /\(fail\) a slow one[\s\S]*plugin tests of claude-plugin\/one FAILED \(exit 1\)/);
  // the full suite runs them with no plugin file changed
  git('add', '.'); git('commit', '-q', '-m', 'plugin');
  env.V2_BASE_SHA = git('rev-parse', 'HEAD'); env.TEST_SCOPE = 'full';
  const full = run();
  assert.equal(full.status, 1, full.stdout);
  assert.match(full.stdout, /1 of 1 test files \(TEST_SCOPE=full\) \+ plugin tests of claude-plugin\/one/);
  assert.match(full.stdout, /plugin tests of claude-plugin\/one FAILED/);
});

test('TEST_ALSO: the named test files run besides the changed-only pick, and the run says so when it ends (lane-red-run.js)', () => {
  const d = tmp('also-');
  const put = (f, text = '') => { mkdirSync(path.join(d, path.dirname(f)), { recursive: true }); writeFileSync(path.join(d, f), text); };
  for (const f of ['test-run.js', 'test-blocking-stdio.js', 'tmp-mark.js', 'is-entry.js']) put(`scripts/${f}`, readFileSync(new URL(`../scripts/${f}`, import.meta.url), 'utf8'));
  put('package.json', '{"type":"module"}');
  put('test/earlier.test.js', "import { test } from 'node:test';\ntest('failed earlier', () => {});\n");
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: d, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-q', '-m', 'start');
  const env = { ...process.env, V2_BASE_SHA: git('rev-parse', 'HEAD') }; delete env.NODE_TEST_CONTEXT; delete env.TEST_SCOPE; delete env.TEST_ALSO;
  const run = (extra) => spawnSync(process.execPath, [path.join(d, 'scripts/test-run.js')], { env: { ...env, ...extra }, encoding: 'utf8' });
  const plain = run({});
  assert.match(plain.stdout, /0 of 1 test files/);
  assert.doesNotMatch(plain.stdout, /asked to run too/);
  const asked = run({ TEST_ALSO: 'test/earlier.test.js test/removed-since.test.js' });
  assert.equal(asked.status, 0, asked.stdout);
  assert.match(asked.stdout, /1 of 1 test files/);
  assert.match(asked.stdout, /failed earlier[\s\S]*test-run: asked to run too: test\/earlier\.test\.js\n/, 'only the file that exists, printed after the tests');
});

// A dashboard restart takes a lane run's output pipe with it: the next write used to end test-run.js at once (EPIPE), with the tests
// still running and no leftover sweep (2026-11-30).
test('a run whose output reader goes away ends its tests and sweeps what they left', { timeout: 90_000, skip: !existsSync('/proc') && 'no /proc' }, async () => {
  const dir = tmp('tr-cut-'), note = path.join(dir, 'daemon.pid'), file = path.join(dir, 'leak.test.mjs');
  // a daemon in its own process group, like a tmux server, and a test that prints until it is ended
  writeFileSync(file, `import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
test('leaves a daemon', async () => {
  const d = spawn('sleep', ['120'], { detached: true, stdio: 'ignore' }); d.unref();
  writeFileSync(${JSON.stringify(note)}, JSON.stringify({ pid: d.pid, tmp: process.env.TMPDIR }));
  for (let i = 0; i < 240; i++) { console.log('still running', i); await new Promise((r) => setTimeout(r, 250)); }
});
`);
  const { NODE_TEST_CONTEXT, TEST_ALSO, ...env } = process.env;
  const run = spawn(process.execPath, [new URL('../scripts/test-run.js', import.meta.url).pathname, file], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const ended = new Promise((r) => run.on('exit', r));
  let left = null;
  const alive = (pid) => { try { return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } };
  try {
    run.stdout.resume(); run.stderr.resume();
    for (let i = 0; i < 200 && !left; i++) { try { left = JSON.parse(readFileSync(note, 'utf8')); } catch { await new Promise((r) => setTimeout(r, 100)); } }
    assert.ok(left, 'the inner test started');
    run.stdout.destroy(); run.stderr.destroy();   // the reader is gone, and no signal is sent
    assert.equal(await ended, 1, 'the cut run does not pass');
    assert.equal(alive(left.pid), false, 'the daemon the test left is ended');
    assert.equal(existsSync(left.tmp), false, 'the run folder is removed');
  } finally {
    run.kill('SIGKILL');
    // red: the inner tests and the daemon are still there, and nothing else would end them
    if (left) { if (alive(left.pid)) process.kill(left.pid, 'SIGKILL'); await endLeftovers(left.tmp, { graceMs: 300 }); rmSync(left.tmp, { recursive: true, force: true }); }
  }
});
