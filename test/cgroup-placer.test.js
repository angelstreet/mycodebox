import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTest, isLaneHeavy, isBatchRender, scopeProps, HEAVY_SCOPE, isStaleScopeError, plan, scopeName, SLICES, sourceOf, blind, LANE_SCOPE, DEFAULT_SOURCE, jobRoot, findHogs, HOG_PASSES, HOG_QUIET_PASSES } from '../scripts/cgroup-placer.js';

test('isTest judges argv shape, not prompt text', () => {
  for (const c of ['npm test', '/usr/bin/node /usr/local/bin/npm test', 'npm ci --no-audit', 'npm run test',
    'node --test --test-timeout=300000 test/a.test.js', '/x/bin/node --test-coverage-functions=0 --test-force-exit /r/test/b.test.js',
    'sh -c npm ci --no-audit --no-fund && npm test', '/bin/bash -c source s.sh && eval \'cd w && npm test 2>&1 | tail -40\'',
    'python3 -m pytest -q', 'npx playwright test', 'node node_modules/.bin/tsc --noEmit -p .', '/usr/local/bin/vpt-tsc ./node_modules/.bin/tsc --noEmit', 'tesseract a.png out -l deu']) assert.equal(isTest(c), true, c);
  for (const c of ['claude --dangerously-skip-permissions', 'node server.js', 'npm start',
    'node /x/cli.js exec --prompt run npm test then commit', 'timeout 40m mcode exec --prompt npm test', 'bash -l', 'node --inspect app.js', 'claude --prompt run tsc --noEmit'])
    assert.equal(isTest(c), false, c);
});

test('plan: core, sessions, tests, orphans; tmux server and placed processes stay', () => {
  const src = '/system.slice/x.service';
  const procs = new Map([
    [10, { ppid: 1, cmd: 'tmux new-session -d', cg: src }],
    [20, { ppid: 10, cmd: 'bash', cg: src }], [21, { ppid: 20, cmd: 'claude', cg: src }],
    [30, { ppid: 10, cmd: 'bash', cg: src }], [31, { ppid: 30, cmd: 'claude', cg: `/${SLICES.sessions}/${scopeName('w 1')}` }],
    [32, { ppid: 31, cmd: 'bash -c npm test', cg: `/${SLICES.sessions}/${scopeName('w 1')}` }],
    [33, { ppid: 32, cmd: 'node --test a.test.js', cg: src }],
    [40, { ppid: 1, cmd: 'node local-stack.mjs up', cg: src }],
  ]);
  const panes = new Map([[20, 'manager'], [30, 'w 1']]);
  const got = Object.fromEntries(plan(procs, panes, new Set([10])).map((m) => [m.pid, `${m.slice}/${m.scope}`]));
  assert.deepEqual(got, {
    20: `${SLICES.core}/cb-manager.scope`, 21: `${SLICES.core}/cb-manager.scope`,
    30: `${SLICES.sessions}/cb-w_1.scope`,
    32: `${SLICES.tests}/cb-tests.scope`, 33: `${SLICES.tests}/cb-tests.scope`,
    40: `${SLICES.sessions}/cb-orphans.scope`,
  });
});

test('plan never moves an ancestor that lives outside the managed cgroups', () => {
  const procs = new Map([[5, { ppid: 1, cmd: 'sshd', cg: null, outside: true }], [6, { ppid: 5, cmd: 'npm test', cg: '/system.slice/x.service' }]]);
  assert.deepEqual(plan(procs, new Map()).map((m) => m.pid), [6]);
});

test('sourceOf: the cgroup of the tmux server, an override wins, a fallback when nothing is readable', () => {
  const cg = { 10: '/system.slice/ghosty-base-session.service', 11: '/codebox.slice/codebox-core.slice/x.scope' };
  assert.equal(sourceOf([10], (p) => cg[p] || ''), 'system.slice/ghosty-base-session.service');
  assert.equal(sourceOf([11, 10], (p) => cg[p] || ''), 'system.slice/ghosty-base-session.service', 'a tmux pid already inside a codebox slice is not the source');
  assert.equal(sourceOf([], () => ''), DEFAULT_SOURCE);
  const lane = { 5: '/system.slice/ghosty-sessions.service', 10: cg[10] };
  assert.equal(sourceOf([5, 10], (p) => lane[p] || ''), 'system.slice/ghosty-base-session.service', 'a lane test tmux server in the dashboard service (lower pid after a wrap) is never the source');
  process.env.CGROUP_SOURCE = 'system.slice/forced.service';
  try { assert.equal(sourceOf([10], (p) => cg[p] || ''), 'system.slice/forced.service'); } finally { delete process.env.CGROUP_SOURCE; }
});

test('blind: panes exist but none of their processes is in the watched cgroups', () => {
  assert.equal(blind(new Map([[20, 'a']]), new Map([[99, {}]])), true);
  assert.equal(blind(new Map([[20, 'a']]), new Map([[20, {}]])), false);
  assert.equal(blind(new Map(), new Map()), false);
});

test('plan: the lane service keeps its server, only its test-shaped processes go to cb-lane.scope; ghosty is core', () => {
  const lane = '/system.slice/ghosty-sessions.service';
  const procs = new Map([
    [1000, { ppid: 1, cmd: 'node /home/x/ghosty-sessions/server.js', cg: lane, lane: true }],
    [1001, { ppid: 1000, cmd: 'git status', cg: lane, lane: true }],
    [1100, { ppid: 1, cmd: 'node scripts/test-run.js', cg: lane, lane: true }],
    [1101, { ppid: 1100, cmd: 'node --test --test-timeout=300000 a.test.js', cg: lane, lane: true }],
    [1102, { ppid: 1101, cmd: 'node server.js', cg: lane, lane: true }],
    [20, { ppid: 10, cmd: 'bash', cg: '/system.slice/x.service' }],
  ]);
  const got = Object.fromEntries(plan(procs, new Map([[20, 'ghosty']]), new Set()).map((m) => [m.pid, `${m.slice}/${m.scope}`]));
  assert.deepEqual(got, { 1101: `${SLICES.tests}/${LANE_SCOPE}`, 1102: `${SLICES.tests}/${LANE_SCOPE}`, 20: `${SLICES.core}/cb-ghosty.scope` });
  procs.get(1101).cg = `/${SLICES.tests}/${LANE_SCOPE}`; procs.get(1102).cg = `/${SLICES.tests}/${LANE_SCOPE}`;
  procs.delete(20);
  assert.deepEqual(plan(procs, new Map(), new Set()).map((m) => m.pid), [], 'already placed: nothing moves again');
});

test('plan: the lane\'s UI review (vite, esbuild, headless chrome) goes to cb-lane.scope, the dashboard server and git stay', () => {
  const lane = '/system.slice/ghosty-sessions.service';
  const procs = new Map([
    [1000, { ppid: 1, cmd: 'node /home/x/ghosty-sessions/server.js', cg: lane, lane: true }],
    [1001, { ppid: 1000, cmd: 'node /home/x/virtualpytest/frontend/node_modules/.bin/vite --config /tmp/ui-review-gate-ab/base/frontend/vite.config.ts', cg: lane, lane: true }],
    [1002, { ppid: 1001, cmd: '/home/x/virtualpytest/frontend/node_modules/@esbuild/linux-x64/bin/esbuild --service=0.25.12 --ping', cg: lane, lane: true }],
    [1003, { ppid: 1000, cmd: '/home/x/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell --type=renderer', cg: lane, lane: true }],
    [1004, { ppid: 1000, cmd: 'git status', cg: lane, lane: true }],
  ]);
  const got = Object.fromEntries(plan(procs, new Map(), new Set()).map((m) => [m.pid, `${m.slice}/${m.scope}`]));
  assert.deepEqual(got, { 1001: `${SLICES.tests}/${LANE_SCOPE}`, 1002: `${SLICES.tests}/${LANE_SCOPE}`, 1003: `${SLICES.tests}/${LANE_SCOPE}` });
  assert.equal(isLaneHeavy('node server.js'), false); assert.equal(isLaneHeavy('claude --dangerously-skip-permissions'), false);
});

test('plan: the lane\'s review program (its exported reviewer, merge worktree or gate folder) and its children go to cb-lane.scope', () => {
  const lane = '/system.slice/ghosty-sessions.service', st = '/home/x/.local/state/ghosty/integration';
  const gate = `${st}/ui-review/reviewer/int-1/scripts/review/ui_review_gate.py`;
  const cmds = {
    1000: [1, 'node /home/x/ghosty-sessions/server.js'],
    1001: [1000, `sh -c UI_REVIEW_FIRST=1 python3 '${gate}' --branch b`],
    1002: [1001, `python3 ${gate} --branch b`],
    1003: [1002, 'ffmpeg -i a.webm b.png'],
    1004: [1000, `python3 -u ${st}/wt/int-2/scripts/check.py`],
    1005: [1000, 'node /tmp/ui-review-gate-ab/serve.mjs'],
    1006: [1000, `git -C ${st}/wt/int-2 status`],
    1007: [1000, `sh -c git -C ${st}/wt/int-2 merge --no-ff b`],
    1008: [1000, 'claude -p read the ui-review-gate log'],
    1009: [1000, 'node /home/x/ghosty-sessions/scripts/other.js /tmp/ui-review-gate-ab'],
  };
  const procs = new Map(Object.entries(cmds).map(([pid, [ppid, cmd]]) => [Number(pid), { ppid, cmd, cg: lane, lane: true }]));
  const got = Object.fromEntries(plan(procs, new Map(), new Set()).map((m) => [m.pid, m.scope]));
  assert.deepEqual(got, Object.fromEntries([1001, 1002, 1003, 1004, 1005].map((p) => [p, LANE_SCOPE])));
});

test('isStaleScopeError: the failed-scope answer is recognised, other errors are not', () => {
  assert.equal(isStaleScopeError({ stderr: 'Call failed: Unit cb-tests.scope was already loaded or has a fragment file.' }), true);
  assert.equal(isStaleScopeError(new Error('Access denied')), false);
});

test('batch renders (blender -b, remotion render) and their children go to cb-heavy.scope: low weight, 2-core quota', () => {
  assert.equal(isBatchRender('/home/u/blender/blender -b --factory-startup --python-exit-code 1 --python products.py -- out 60'), true);
  assert.equal(isBatchRender('blender --background scene.blend -a'), true);
  assert.equal(isBatchRender('blender scene.blend'), false, 'an interactive Blender stays with its session');
  assert.equal(isBatchRender('npx remotion render src/index.ts Ep1 out.mp4'), true);
  assert.equal(isBatchRender('node /w/node_modules/.bin/remotion render Ep1'), true);
  assert.equal(isBatchRender('npx remotion studio'), false);
  assert.equal(isBatchRender('claude "run blender -b and remotion render"'), false, 'a prompt naming them is not one');
  const src = '/system.slice/x.service', sess = `/${SLICES.sessions}/${scopeName('w')}`;
  const procs = new Map([
    [10, { ppid: 1, cmd: 'tmux new-session -d', cg: src }],
    [20, { ppid: 10, cmd: 'bash', cg: sess }], [21, { ppid: 20, cmd: 'claude', cg: sess }],
    [22, { ppid: 21, cmd: '/opt/blender/blender -b --python products.py', cg: sess }],
    [23, { ppid: 22, cmd: 'python3 helper.py', cg: sess }],
    [24, { ppid: 21, cmd: 'npm test', cg: sess }],
  ]);
  const got = Object.fromEntries(plan(procs, new Map([[20, 'w']]), new Set([10])).map((m) => [m.pid, `${m.slice}/${m.scope}`]));
  assert.deepEqual(got, { 22: `${SLICES.tests}/${HEAVY_SCOPE}`, 23: `${SLICES.tests}/${HEAVY_SCOPE}`, 24: `${SLICES.tests}/cb-tests.scope` });
  procs.get(22).cg = procs.get(23).cg = `/${SLICES.tests}/${HEAVY_SCOPE}`;
  assert.deepEqual(plan(procs, new Map([[20, 'w']]), new Set([10])).filter((m) => m.scope === HEAVY_SCOPE), [], 'placed once');
  assert.deepEqual(scopeProps(HEAVY_SCOPE), ['CPUWeight', 't', '10', 'CPUQuotaPerSecUSec', 't', '2000000']);
  assert.deepEqual(scopeProps('cb-tests.scope'), []);
});

test('findHogs: a script that fans out over the cores is capped, its agent is not, and it returns once quiet', () => {
  const sess = `/${SLICES.sessions}/${scopeName('w')}`;
  const mk = (pid, ppid, cmd) => [pid, { ppid, cmd, cg: sess, start: String(pid), ticks: 0 }];
  const procs = new Map([mk(20, 10, '-bash'), mk(21, 20, 'claude --model opus'), mk(30, 21, '/bin/bash -c python3 run.py'), mk(31, 30, 'python3 run.py'),
    mk(32, 31, 'python3 run.py'), mk(33, 31, 'python3 run.py'), mk(40, 21, '/bin/bash -c sleep 9'), mk(50, 30, 'claude -p review')]);
  const panes = new Map([[20, 'w']]); const tm = new Set([10]); const state = new Map(); let now = 1000;
  assert.equal(jobRoot(33, procs, panes, tm), 30); assert.equal(jobRoot(21, procs, panes, tm), null); assert.equal(jobRoot(50, procs, panes, tm), null, 'a nested agent is never part of a job');
  // the work is short children: it only shows up in the workers' reaped-children time. The agents burn as much and must stay.
  const step = (t) => { now += 2000; for (const p of [32, 33]) procs.get(p).ticks += t; for (const p of [21, 50]) procs.get(p).ticks += 800; return findHogs(procs, panes, tm, state, now); };
  step(0);
  for (let i = 1; i < HOG_PASSES; i++) assert.equal(step(300).size, 0, 'a short burst is left alone');
  const hogs = step(300);
  assert.deepEqual([...hogs].sort(), [30, 31, 32, 33]);
  assert.deepEqual(plan(procs, panes, tm, hogs).map((m) => `${m.pid} ${m.scope}`), [30, 31, 32, 33].map((p) => `${p} cb-tests.scope`));
  for (let i = 1; i < HOG_QUIET_PASSES; i++) assert.equal(step(0).size, 4);
  assert.equal(step(0).size, 0, 'quiet for a minute: back to its session');
});

test('findHogs: a reused pid starts from zero', () => {
  const state = new Map(); const panes = new Map([[20, 'w']]);
  const at = (start, ticks) => new Map([[20, { ppid: 10, cmd: 'bash', cg: '' }], [21, { ppid: 20, cmd: 'claude', cg: '' }], [30, { ppid: 21, cmd: 'python3 a.py', cg: '', start, ticks }]]);
  for (let i = 0; i <= HOG_PASSES; i++) findHogs(at('1', i * 600), panes, new Set(), state, i * 2000);
  assert.equal(state.get(30).hog, true);
  assert.equal(findHogs(at('2', 9e6), panes, new Set(), state, 60000).size, 0);
});

test('jobRoot: an agent is known by its program or package, not by a folder in the path', () => {
  const root = (cmd) => jobRoot(31, new Map([[20, { ppid: 10, cmd: 'bash' }], [21, { ppid: 20, cmd: 'claude' }], [30, { ppid: 21, cmd: 'bash -c x' }], [31, { ppid: 30, cmd }]]), new Map([[20, 'w']]));
  for (const c of ['python3 /tmp/claude-1000/scratch/run.py', 'python3 /home/x/.claude/skills/a/run.py', 'xargs -P 6 tesseract']) assert.equal(root(c), 30, c);
  for (const c of ['node /usr/lib/node_modules/@openai/codex/bin/run.js', 'node /usr/bin/mcode exec', '/home/x/.local/bin/claude -p hi']) assert.equal(root(c), null, c);
});
