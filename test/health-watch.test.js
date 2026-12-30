// Pure parts of scripts/health-watch.js: thresholds, owner resolution, scratch eligibility, worktree class, debounce, event shape.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanTmp, cleanTmpRoots, readInodes, DEFAULT_CONFIG, evalLoad, evaluate, findRunaways, resolveOwner, ownerLabel, scratchEligible, classifyWorktree, shouldWake, buildEvent, recordManagerEvent, managerEventUrl, isStuckNodeTest, parsePs, scanWorktrees, worktreeIsLive, worktreeReport, runOptionalFixes, stripDeletedSuffix, readProcCwds, readProcFds, mergeTarget, parseWorktreePorcelain, configRepos, configRoots, readCpuPressure300 } from '../scripts/health-watch.js';

const cfg = DEFAULT_CONFIG;
const base = { diskPct: 50, diskFreeGB: 30, load1: 0.5, load5: 0.5, cores: 6, ramAvailPct: 50, runaways: [], stuck: [], defunct: 0 };
const proc = (o) => ({ pid: 10, ppid: 1, etimes: 10 * 3600, rssKB: 100 * 1024, mine: true, pcpu: 0, stat: 'S', args: '/usr/bin/foo --bar', ...o });

test('evaluate: healthy trips nothing; disk/ram thresholds are inclusive/exclusive as documented', () => {
  assert.deepEqual(evaluate(base, cfg, false), []);
  assert.equal(evaluate({ ...base, diskPct: 85 }, cfg, false)[0].type, 'disk');
  assert.equal(evaluate({ ...base, diskPct: 84 }, cfg, false).length, 0);
  assert.equal(evaluate({ ...base, ramAvailPct: 9.9 }, cfg, false)[0].type, 'ram');
  assert.equal(evaluate({ ...base, ramAvailPct: 10 }, cfg, false).length, 0);
  assert.equal(evaluate({ ...base, defunct: 51 }, cfg, false)[0].type, 'defunct');
  assert.equal(evaluate({ ...base, defunct: 50 }, cfg, false).length, 0);
});

test('evalLoad: needs sustained load over the whole window', () => {
  const now = 1e9, m = 60000;
  const hi = (t) => ({ t, load1: 8, load5: 8 });
  assert.equal(evalLoad([hi(now)], now, 6, 1, 10).tripped, false, 'one sample is not sustained');
  assert.equal(evalLoad([hi(now - 5 * m), hi(now)], now, 6, 1, 10).tripped, false, '5 min coverage < 10');
  assert.equal(evalLoad([hi(now - 10 * m), hi(now - 5 * m), hi(now)], now, 6, 1, 10).tripped, true);
  assert.equal(evalLoad([hi(now - 10 * m), { t: now - 5 * m, load1: 1, load5: 7 }, hi(now)], now, 6, 1, 10).tripped, false, 'a dip resets it');
  assert.equal(evalLoad([hi(now - 10 * m), { t: now - 5 * m, load1: 8, load5: 2 }, hi(now)], now, 6, 1, 10).tripped, false, 'load5 must be high too');
});

test('findRunaways: age AND (rss or cpu); skips young, foreign, claude/tmux and protected pids', () => {
  const procs = [
    proc({ pid: 1, rssKB: 2000 * 1024 }), proc({ pid: 2, cpu: 95 }), proc({ pid: 3, rssKB: 2000 * 1024, etimes: 3600 }),
    proc({ pid: 4, rssKB: 2000 * 1024, mine: false }), proc({ pid: 5, rssKB: 2000 * 1024, args: 'claude --resume x' }),
    proc({ pid: 6, rssKB: 2000 * 1024, args: 'tmux: server' }), proc({ pid: 7, rssKB: 2000 * 1024 }), proc({ pid: 8, cpu: 10 }),
  ];
  assert.deepEqual(findRunaways(procs, cfg, new Set([7])).map((p) => p.pid), [1, 2]);
});

test('findRunaways: the agent of a tmux pane is not a runaway; its children still are (3 false alerts 2026-10-20)', () => {
  // Real topology on codebox: pane 100 -> bash launch script -> agent, plus the agent run straight from the pane.
  const panes = new Set([100, 200]);
  const hot = { etimes: 6 * 3600, rssKB: 1500 * 1024, cpu: 114 };
  const procs = [
    proc({ pid: 100, ppid: 1, args: '-bash', ...hot }),
    proc({ pid: 200, ppid: 100, args: 'minimax-code', ...hot }),
    proc({ pid: 201, ppid: 100, args: '/home/u/.local/bin/claude --dangerously-skip-permissions', ...hot }),
    proc({ pid: 202, ppid: 100, args: 'node /home/u/lib/node_modules/@minimax-ai/code/cli.js', ...hot }),
    proc({ pid: 203, ppid: 100, args: 'node /home/u/lib/node_modules/@openai/codex/bin/cli.js', ...hot }),
    proc({ pid: 110, ppid: 100, args: 'bash /home/u/handovers/task.launch.sh' }),      // pane shell -> launch script
    proc({ pid: 111, ppid: 110, args: 'minimax-code', ...hot }),                       // the agent behind it
    proc({ pid: 112, ppid: 110, args: 'python3 build.py', ...hot }),                   // same wrapper, but not an agent
    proc({ pid: 210, ppid: 201, args: 'node --test test/foo.test.js', ...hot }),        // child of the agent: still a candidate
    proc({ pid: 211, ppid: 100, args: 'npm run build', ...hot }),                      // not an agent command
    proc({ pid: 300, ppid: 99, args: 'minimax-code', ...hot }),                         // agent-shaped but no pane
  ];
  assert.deepEqual(findRunaways(procs, cfg, new Set(), panes).map((p) => p.pid), [100, 112, 210, 211, 300],
    'only the agents (200-203, 111) are exempt; shells, launch-script children and agent children keep the normal rule');
  assert.deepEqual(findRunaways(procs, cfg, new Set()).map((p) => p.pid), [100, 200, 202, 203, 111, 112, 210, 211, 300],
    'without pane info the behaviour is unchanged (201 `claude` was already exempt before this change)');
});

test('findRunaways: the dashboard and the usage collector are services, never runaways (collector killed 2026-12-07)', () => {
  const hot = { etimes: 6 * 3600, rssKB: 1500 * 1024, cpu: 95 };
  const procs = [
    proc({ pid: 1, args: 'node /home/u/ghosty-sessions/server.js', ...hot }),
    proc({ pid: 2, args: 'node /home/u/ghosty-sessions/usage/ingest.js', ...hot }),
    proc({ pid: 3, args: 'node /home/u/other/usage/ingest.js', ...hot }),
  ];
  assert.deepEqual(findRunaways(procs, cfg).map((p) => p.pid), [3]);
});

test('isStuckNodeTest: bare node --test only', () => {
  assert.equal(isStuckNodeTest('node --test'), true);
  assert.equal(isStuckNodeTest('/usr/local/bin/node --test'), true);
  assert.equal(isStuckNodeTest('node --test test/a.test.js'), false);
  assert.equal(isStuckNodeTest('node server.js'), false);
  assert.equal(isStuckNodeTest('/usr/bin/node --test-concurrency=3 --test'), true);
  assert.equal(isStuckNodeTest('nice node --test'), false);
  assert.equal(isStuckNodeTest('/usr/bin/node run.js --test'), false);
  // a long command line of flag-like tokens must not backtrack (156 s of CPU per tick, 2026-11-26)
  const long = '/usr/bin/node ' + Array.from({ length: 4000 }, (_, i) => `--opt-${i}=a-b-c-d-e-f`).join(' ') + ' x/node file.js';
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 50; i++) assert.equal(isStuckNodeTest(long), false);
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 500, 'linear on a long command line');
});

test('resolveOwner: walks the parent chain to tmux pane and claude session', () => {
  const table = new Map([[100, 90], [90, 80], [80, 70], [70, 1], [200, 1]]);
  const panes = new Map([[80, 'task9']]);
  const claude = new Map([[70, { sessionId: 'abcdef12-0000' }]]);
  const o = resolveOwner(100, table, panes, claude);
  assert.equal(o.tmux, 'task9'); assert.ok(o.claude);
  assert.equal(ownerLabel(o), 'tmux:task9');
  assert.equal(ownerLabel(resolveOwner(70, table, new Map(), claude)), 'claude:abcdef12');
  assert.equal(ownerLabel(resolveOwner(200, table, panes, claude)), 'none');
  const loop = new Map([[5, 6], [6, 5]]);
  assert.equal(ownerLabel(resolveOwner(5, loop, new Map(), new Map())), 'none', 'cycle terminates');
});

test('scratchEligible: live vs dead session, age, shape', () => {
  const now = 10 * 86400000, id = '11111111-2222-3333-4444-555555555555';
  const e = (o) => ({ name: id, isDir: true, isSymlink: false, mtimeMs: now - 3 * 86400000, ...o });
  assert.equal(scratchEligible(e(), new Set(), now, 2).ok, true);
  assert.equal(scratchEligible(e(), new Set([id]), now, 2).ok, false, 'live session');
  assert.equal(scratchEligible(e({ mtimeMs: now - 3600000 }), new Set(), now, 2).ok, false, 'too young');
  assert.equal(scratchEligible(e({ name: 'scratchpad' }), new Set(), now, 2).ok, false, 'not a session id');
  assert.equal(scratchEligible(e({ isSymlink: true }), new Set(), now, 2).ok, false, 'symlink');
  assert.equal(scratchEligible(e({ isDir: false }), new Set(), now, 2).ok, false, 'file');
});

test('classifyWorktree: only clean+merged+no session+worktree is removable', () => {
  const ok = { isWorktree: true, clean: true, merged: true, liveSession: false };
  assert.equal(classifyWorktree(ok), 'removable');
  assert.equal(classifyWorktree({ ...ok, isWorktree: false }), 'not-worktree');
  assert.equal(classifyWorktree({ ...ok, liveSession: true }), 'live-session');
  assert.equal(classifyWorktree({ ...ok, clean: false }), 'dirty');
  assert.equal(classifyWorktree({ ...ok, merged: false }), 'unmerged');
  // E51: two more reasons to keep a worktree, both added without touching the criteria above
  assert.equal(classifyWorktree({ ...ok, recentActivity: true }), 'recent-activity');
  assert.equal(classifyWorktree({ ...ok, unstarted: true }), 'unstarted');
});

test('shouldWake: debounce 6 h, worsened disk bypasses it', () => {
  const h = 3600000, now = 100 * h, disk = (s) => ({ type: 'disk', severity: s });
  assert.equal(shouldWake(disk(86), undefined, now, 6).why, 'new');
  assert.equal(shouldWake(disk(86), { at: now - h, severity: 86 }, now, 6).wake, false);
  assert.equal(shouldWake(disk(88), { at: now - h, severity: 86 }, now, 6).wake, false, '+2 is not enough');
  assert.equal(shouldWake(disk(89), { at: now - h, severity: 86 }, now, 6).why, 'worsened');
  assert.equal(shouldWake(disk(86), { at: now - 7 * h, severity: 86 }, now, 6).why, 'window elapsed');
  assert.equal(shouldWake({ type: 'runaway', severity: 0 }, { at: now - h, severity: 0 }, now, 6).wake, false);
});

test('buildEvent: manager-events shape, title <= 80, body <= 300, no jev', () => {
  const issue = { key: 'disk', type: 'disk', title: 'x'.repeat(200), what: 'y'.repeat(500) };
  const ev = buildEvent(issue, 'Auto-freed 1 GB.', '/home/u/.local/state/ghosty/health-reports/r.md', 1e12);
  assert.deepEqual(Object.keys(ev), ['at', 'key', 'kind', 'title', 'body', 'url', 'priority']);
  assert.equal(ev.kind, 'health'); assert.equal(ev.key, 'health:disk');
  assert.ok(ev.title.length <= 80); assert.ok(ev.body.length <= 300);
  assert.equal(ev.at, new Date(1e12).toISOString());
  assert.equal(buildEvent({ key: 'load', title: 't', what: 'w', decision: true }, '', 'p', 1).priority, 'high');
  const short = buildEvent({ key: 'disk', title: 'disk 86% full', what: 'Disk / is 86% full.' }, 'Auto-freed 2.0 GB.', '/r.md', 1);
  assert.match(short.body, /Disk \/ is 86% full\. Auto-freed 2\.0 GB\. Report: \/r\.md/);
});

// 2026-12-05 (TASK-302): the wake line goes through the dashboard so the rules executor acts while the manager is paused.
test('recordManagerEvent hands a health line to the dashboard, else appends it to the feed', async () => {
  const dir = tmp('hw-post-');
  const ev = buildEvent({ type: 'disk', key: 'disk', severity: 91, title: 'disk 91% full', what: 'Disk / is 91% full (9 GB free, limit 85%).' }, '', '/r.md', Date.now());
  const posted = [];
  assert.equal(await recordManagerEvent(ev, { stateDir: dir, postEvent: async (e) => { posted.push(e); return true; } }), 'posted');
  assert.deepEqual(posted.map((e) => e.key), ['health:disk']);
  assert.equal(existsSync(join(dir, 'manager-events.jsonl')), false, 'a posted line is not appended a second time');

  const tried = [];
  assert.equal(await recordManagerEvent(ev, { stateDir: dir, postEvent: async (e) => { tried.push(e); return false; } }), 'file');
  const lines = readFileSync(join(dir, 'manager-events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(tried.length, 1);
  assert.deepEqual(lines.map((l) => [l.kind, l.key]), [['health', 'health:disk']]);

  assert.equal(await recordManagerEvent(ev, { stateDir: dir, url: 'http://127.0.0.1:1', timeoutMs: 500 }), 'file', 'a dead dashboard falls back to the file');
  assert.equal(managerEventUrl({ GHOSTY_URL: 'http://127.0.0.1:9000' }), 'http://127.0.0.1:9000');
  assert.equal(managerEventUrl({}), 'http://127.0.0.1:7777');
});

test('parsePs: parses rows and the owner uid', () => {
  const rows = parsePs('  12   1  7300  2048 1000  1.5 Ssl node --test\n  13  12  5  0 0  0.0 Z [x] <defunct>\n', 1000);
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].pid, rows[0].mine, rows[0].args], [12, true, 'node --test']);
  assert.equal(rows[1].mine, false);
});

test('findTestLeftovers: orphaned test runs older than the limit, with their whole subtree; live and young ones are left alone', async () => {
  const { findTestLeftovers, isTestArgs } = await import('../scripts/health-watch.js');
  const H = 3600;
  const procs = [
    // 2026-10-15: manager-fresh.sh orphan whose children are the fake git/tmux of a test fixture
    { pid: 10, ppid: 1, etimes: 90 * H, mine: true, args: '/bin/bash /home/user/repo-wt/scripts/manager-fresh.sh' },
    { pid: 11, ppid: 10, etimes: 90 * H, mine: true, args: '/usr/local/bin/node /tmp/rv2-fresh-y0SA70/bin/git -C /tmp/x fetch -q origin' },
    { pid: 20, ppid: 1, etimes: 11 * H, mine: true, args: 'node --import ./checks/freeze-assert.mjs test/report.test.js' },
    { pid: 30, ppid: 1, etimes: 13 * H, mine: true, args: 'node /home/user/app/node_modules/.pnpm/tinypool@1.1.1/node_modules/tinypool/dist/entry/process.js' },
    // not leftovers: a test run with a live parent, a young orphan, an orphan that is not a test, someone else's
    { pid: 40, ppid: 400, etimes: 20 * H, mine: true, args: 'node --test test/a.test.js' },
    { pid: 50, ppid: 1, etimes: 10 * 60, mine: true, args: 'node --test test/b.test.js' },
    { pid: 60, ppid: 1, etimes: 50 * H, mine: true, args: 'python3 work/rangeserver.py site 8901' },
    { pid: 70, ppid: 1, etimes: 50 * H, mine: false, args: 'node --test test/c.test.js' },
    { pid: 80, ppid: 1, etimes: 50 * H, mine: true, args: 'node /home/user/ghosty-sessions/server.js' },
  ];
  const got = findTestLeftovers(procs, 60);
  assert.deepEqual(got.map((l) => [l.pid, l.pids.sort((a, b) => a - b)]), [[10, [10, 11]], [20, [20]], [30, [30]]]);
  assert.ok(isTestArgs('node_modules/.bin/vitest run'));
  assert.ok(!isTestArgs('node server.js --testing-mode'));
});

// ---- leftover fixture workers (2026-12-02: a fake `mcode` from a v2 bench run alive since Nov 28, plus three
// private tmux servers from test runs; findTestLeftovers never saw them: their args carry no test marker)

test('programPath: the binary, or the script an interpreter was given', async () => {
  const { programPath } = await import('../scripts/health-watch.js');
  assert.equal(programPath('/usr/bin/tmux -L s new-session'), '/usr/bin/tmux'); // not a tmux start
  assert.equal(programPath('node /tmp/gtr-x/bin/mcode exec --cwd /tmp/gtr-x'), '/tmp/gtr-x/bin/mcode');
  assert.equal(programPath('node server.js'), '', 'a relative script is not a path');
  assert.equal(programPath('python3 -m http.server 8765'), '', '-m is not a script path');
  assert.equal(programPath(''), '');
});

test('privateTmuxSocket: a private server of a test run only (the default server and a personal socket are not)', async () => {
  const { privateTmuxSocket } = await import('../scripts/health-watch.js');
  // These command lines are DATA (the guard reads a start from the source text): this file starts no tmux server.
  assert.equal(privateTmuxSocket('/usr/bin/tmux -L altscroll-7afe6b0e new-session -d -s mouse'), 'altscroll-7afe6b0e'); // not a tmux start
  assert.equal(privateTmuxSocket('/usr/bin/tmux -L diskfull-eab843b8 new-session -d -s box'), 'diskfull-eab843b8'); // not a tmux start
  assert.equal(privateTmuxSocket('/usr/bin/tmux -L starterwire1573321 new-session -d -s lead'), 'starterwire1573321'); // not a tmux start
  assert.equal(privateTmuxSocket('/usr/bin/tmux --socket cmdlist31337 new-session -d'), 'cmdlist31337'); // not a tmux start
  assert.equal(privateTmuxSocket('tmux new-session -d -A -s ghosty'), null, 'the default server is never a candidate'); // not a tmux start
  assert.equal(privateTmuxSocket('/usr/bin/tmux -L work new-session -d'), null, 'a socket a person named is never touched'); // not a tmux start
  assert.equal(privateTmuxSocket('/usr/bin/tmux -L altscroll-7afe6b0e list-sessions'), null, 'a client is not the server');
  assert.equal(privateTmuxSocket('/usr/bin/tmux -L altscroll-7afe6b0e'), null, 'no start in the command: not the server');
});

test('findFixtureLeftovers: an orphan stub in a temp dir and an orphan private tmux server, with their subtrees', async () => {
  const { findFixtureLeftovers } = await import('../scripts/health-watch.js');
  const H = 3600;
  const cwds = new Map([[100, '/tmp/gtr-mBfkJ0/v2-r4-DwxY4O/root/w5 (deleted)'], [101, '/tmp/gtr-mBfkJ0/v2-r4-DwxY4O/root/w5 (deleted)']]);
  const procs = [
    // the fake `mcode` of a v2 bench run: parent gone, working directory already deleted
    { pid: 100, ppid: 1, etimes: 85 * H, mine: true, args: 'node /tmp/gtr-mBfkJ0/v2-r4-DwxY4O/bin/mcode exec --cwd /tmp/gtr-mBfkJ0/v2-r4-DwxY4O/root/w5 --output-format stream-json --permission full --timeout 33s hi' },
    { pid: 101, ppid: 100, etimes: 85 * H, mine: true, args: 'node /tmp/gtr-mBfkJ0/v2-r4-DwxY4O/bin/mcode child' },
    // a private tmux server from a test run, with the fixture it runs (command lines are DATA: no tmux is started here)
    { pid: 200, ppid: 1, etimes: 69 * H, mine: true, args: '/usr/bin/tmux -L altscroll-7afe6b0e new-session -d -s mouse -x 80 -y 20 STRAY_LOG=/tmp/gtr-oFf9ij/stray.log /home/user/repo/test/fixtures/fake-fullscreen-tui.mjs' }, // not a tmux start
    { pid: 201, ppid: 200, etimes: 69 * H, mine: true, args: '/home/user/.local/node/bin/node /home/user/repo/test/fixtures/fake-fullscreen-tui.mjs' },
    // left alone: a live parent, a young orphan, the dashboard's own tmux server, a private client, another user's process
    { pid: 300, ppid: 400, etimes: 20 * H, mine: true, args: 'node /tmp/gtr-x/bin/mcode exec' },
    { pid: 310, ppid: 1, etimes: 10 * 60, mine: true, args: 'node /tmp/gtr-x/bin/mcode exec' },
    { pid: 320, ppid: 1, etimes: 90 * H, mine: true, args: 'tmux new-session -d -A -s ghosty -c /home/user/ghosty-sessions exec claude' }, // not a tmux start
    { pid: 330, ppid: 1, etimes: 90 * H, mine: true, args: '/usr/bin/tmux -L altscroll-7afe6b0e list-sessions' },
    { pid: 340, ppid: 1, etimes: 90 * H, mine: false, args: 'node /tmp/gtr-x/bin/mcode exec' },
    { pid: 350, ppid: 1, etimes: 90 * H, mine: true, args: 'node /home/user/ghosty-sessions/server.js' },
    // a daemon someone started by hand from /tmp, with a real working directory: left alone
    { pid: 360, ppid: 1, etimes: 90 * H, mine: true, args: 'node /tmp/mytool/serve.js --port 9000' },
    // a personal private tmux session: left alone
    { pid: 370, ppid: 1, etimes: 90 * H, mine: true, args: '/usr/bin/tmux -L work new-session -d -s mine' }, // not a tmux start
  ];
  const got = findFixtureLeftovers(procs, { minAgeMin: 30, tmpRoots: ['/tmp'], cwds });
  assert.deepEqual(got.map((l) => [l.pid, l.kind, l.socket, l.pids.sort((a, b) => a - b)]), [
    [100, 'stub', null, [100, 101]],
    [200, 'private-tmux', 'altscroll-7afe6b0e', [200, 201]],
  ]);
  // a protected pid is never a candidate
  assert.deepEqual(findFixtureLeftovers(procs, { minAgeMin: 30, tmpRoots: ['/tmp'], cwds, protectedPids: new Set([100]) }).map((l) => l.pid), [200]);
  // the age limit is honored
  assert.deepEqual(findFixtureLeftovers(procs, { minAgeMin: 100 * 60, tmpRoots: ['/tmp'], cwds }).map((l) => l.pid), []);
  // a stub in a temp dir whose working directory is also in a temp dir is a leftover
  const inTmp = findFixtureLeftovers([{ pid: 380, ppid: 1, etimes: 90 * H, mine: true, args: 'node /tmp/gtr-x/bin/mcode exec' }],
    { minAgeMin: 30, tmpRoots: ['/tmp'], cwds: new Map([[380, '/tmp/gtr-x/work']]) });
  assert.deepEqual(inTmp.map((l) => l.pid), [380]);
});

test('evaluate: a leftover fixture worker is an issue of its own', async () => {
  const { evaluate } = await import('../scripts/health-watch.js');
  const issues = evaluate({ ...base, fixtureLeftovers: [{ pid: 100, kind: 'stub', etimes: 85 * 3600, pids: [100, 101] }] }, cfg, false);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].type, 'fixture-leftover');
  assert.equal(issues[0].decision, false, 'it needs no decision: it is nobody\'s work');
  assert.match(issues[0].what, /pid 100 stub/);
});

test('runOptionalFixes: the leftover fixture workers are killed, and the log says which', async () => {
  const { runOptionalFixes } = await import('../scripts/health-watch.js');
  const { spawn } = await import('node:child_process');
  const log = [];
  const child = spawn('/bin/sleep', ['300'], { stdio: 'ignore' });
  const issues = [{ type: 'fixture-leftover', leftovers: [{ pid: child.pid, kind: 'stub', socket: null, pids: [child.pid] }] }];
  runOptionalFixes({ cfg: { fixLevel: 'cleanup' }, dryRun: false, wts: [], log }, issues);
  assert.equal(issues[0].fixed, true);
  assert.match(log.join('\n'), /kill 1 processes of 1 leftover fixture worker\(s\): pid \d+ \(stub\)/);
  // a killed child stays a zombie until the parent reaps it: it must not be RUNNING any more
  const running = (pid) => { try { const s = readFileSync(`/proc/${pid}/stat`, 'utf8'); return s.slice(s.lastIndexOf(')') + 2).split(' ')[0] !== 'Z'; } catch { return false; } };
  assert.equal(running(child.pid), false, 'the process is not running any more');
});

test('runOptionalFixes: a dry run kills nothing', async () => {
  const { runOptionalFixes } = await import('../scripts/health-watch.js');
  const log = [];
  const issues = [{ type: 'fixture-leftover', leftovers: [{ pid: 999999, kind: 'private-tmux', socket: 'x', pids: [999999] }] }];
  runOptionalFixes({ cfg: { fixLevel: 'cleanup' }, dryRun: true, wts: [], log }, issues);
  assert.match(log.join('\n'), /WOULD kill 1 processes/);
});

// ---- tmp auto-clean + inode check
import { mkdirSync, writeFileSync, symlinkSync, utimesSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TMP_MARK, makeTmp, makeTmpAsync } from '../scripts/tmp-mark.js';
import { PREFIX } from '../scripts/test-dashboard.js';
import { homedir } from 'node:os';
import { basename, join, relative } from 'node:path';

// Every file under test/ and scripts/, sub-folders too, that makes a temp folder some other way than tmp-mark.js. The node call is
// refused by name, so an aliased import or a call on `fs.promises` is seen as well as a plain one. Comment lines do not count.
const RAW_TMP = new RegExp([`\\bmkd${'temp'}(Sync)?\\b`, `\\bmkdir(Sync)?\\(\\s*(path\\.)?(join|resolve)\\(\\s*(os\\.)?tmp${'dir'}\\(\\)`].join('|'));
const RAW_TMP_PY = new RegExp(`\\bmkd${'temp'}\\b|\\bTemporary${'Directory'}\\b`);
function rawTmpUses(root) {
  const hits = []; let seen = 0;
  for (const d of ['test', 'scripts']) for (const e of readdirSync(join(root, d), { recursive: true, withFileTypes: true })) {
    const rel = relative(root, join(e.parentPath ?? e.path, e.name));
    // python outside test/ is tooling, not a test
    const re = /\.[cm]?[jt]s$/.test(rel) ? RAW_TMP : /^test\/.*\.py$/.test(rel) ? RAW_TMP_PY : null;
    if (!e.isFile() || !re || rel === 'scripts/tmp-mark.js' || rel.includes('node_modules')) continue;
    seen++;
    readFileSync(join(root, rel), 'utf8').split('\n').forEach((line, i) => { if (!/^\s*(\/\/|#)/.test(line) && re.test(line)) hits.push(`${rel}:${i + 1}`); });
  }
  return { hits, seen };
}

test('every temp folder of test/ and scripts/ is made with the shared mark (scripts/tmp-mark.js)', () => {
  const { hits, seen } = rawTmpUses(fileURLToPath(new URL('..', import.meta.url)));
  assert.ok(seen > 300, `the scan read only ${seen} files`);
  assert.deepEqual(hits, [], 'make these with tmp() (test/helpers-tmp.js) or makeTmp / makeTmpAsync (scripts/tmp-mark.js), else the cleanup never removes them');
});

test('a new test folder cannot be missed: the other ways to make one are refused, and every shared way is cleaned', async () => {
  const root = makeTmp('guard-');
  try {
    const call = `mkd${'temp'}`, td = `tmp${'dir'}()`;
    const planted = {
      'test/plain.test.js': `const d = ${call}Sync(join(${td}, 'brand-new-'));`,
      'test/alias.test.js': `import { ${call}Sync as make } from 'node:fs';`,
      'test/deep/nested/async.mjs': `const d = await fs.promises.${call}(base);`,
      'test/fixed-name.test.js': `mkdirSync(path.join(os.${td}, 'brand-new'));`,
      'scripts/new-harness.js': `const d = fs.${call}Sync(prefix);`,
      'test/browser/new.py': `d = tempfile.${call}()`,
      'test/ok.test.js': `// ${call} in a comment\nconst d = makeTmp('brand-new-');`,
    };
    for (const [f, text] of Object.entries(planted)) { mkdirSync(join(root, f, '..'), { recursive: true }); writeFileSync(join(root, f), `${text}\n`); }
    assert.deepEqual(rawTmpUses(root).hits.sort(), Object.keys(planted).filter((f) => f !== 'test/ok.test.js').map((f) => `${f}:1`).sort());
    // a name nobody has seen before, made each shared way, is removed once old; the same name without the mark stays
    const box = join(root, 'box'); mkdirSync(box);
    const made = [makeTmp('never-seen-', box), await makeTmpAsync('never-seen-async-', box)];
    assert.ok(made.every((d) => basename(d).startsWith(TMP_MARK)));
    mkdirSync(join(box, 'never-seen-unmarked'));
    assert.equal(cleanTmp({ root: box, now: Date.now() + 3 * 3600e3 }).removed, 2);
    assert.deepEqual(readdirSync(box), ['never-seen-unmarked']);
    assert.ok(basename(tmp('never-seen-helper-')).startsWith(TMP_MARK), 'the tracked helper marks too');
    assert.ok(PREFIX.startsWith(TMP_MARK), 'so does the test dashboard, which reaps by that prefix');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('cleanTmp: removes only old, own, marked real dirs; never follows symlinks; bounded', () => {
  const root = makeTmp('tmpclean-test-', homedir());
  try {
    const now = Date.now(), old = new Date(now - 3 * 3600e3), fresh = new Date(now - 600e3);
    const mk = (name, t) => { const p = join(root, name); mkdirSync(join(p, 'sub'), { recursive: true }); writeFileSync(join(p, 'sub', 'f'), 'x'); utimesSync(p, t, t); return p; };
    const m = (name) => `${TMP_MARK}${name}`;
    mk(m('old1'), old); mk(m('old2'), old); mk(m('fresh'), fresh);
    // names the old prefix list matched, and the mark anywhere but at the start: not the cleanup's to remove
    const kept = ['other-old', 'dd-old', 'tasks-old', 'cbs-old', 'gtr-old', `x-${TMP_MARK}old`, 'ghtmp', 'victim'];
    for (const k of kept) mk(k, old);
    writeFileSync(join(root, m('file')), 'x');
    const victim = join(root, 'victim');
    symlinkSync(victim, join(root, m('link')));
    const uid = process.getuid();
    const r0 = cleanTmp({ root, uid: uid + 1, now });
    assert.equal(r0.removed, 0, 'other owner untouched');
    const r1 = cleanTmp({ root, uid, now, maxRemovals: 1 });
    assert.deepEqual([r1.removed, r1.truncated], [1, true], 'bounded by count');
    const r2 = cleanTmp({ root, uid, now });
    assert.equal(r2.removed, 1);
    assert.deepEqual(readdirSync(root).sort(), [m('file'), m('fresh'), m('link'), ...kept].sort());
    assert.ok(existsSync(join(victim, 'sub', 'f')), 'symlink target intact');
    // time budget: a clock that jumps stops the sweep without throwing
    mk(m('old3'), old);
    let t = 0; const r3 = cleanTmp({ root, uid, now, budgetMs: 10, clock: () => (t += 100) });
    assert.deepEqual([r3.removed, r3.truncated], [0, true]);
    assert.equal(cleanTmp({ root, uid, now, dryRun: true }).removed, 1);
    assert.ok(existsSync(join(root, m('old3'))), 'dry run deletes nothing');
    assert.doesNotThrow(() => cleanTmp({ root: join(root, 'missing'), uid }));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('cleanTmpRoots: sweeps the temp and the home folder, marked names only', () => {
  const box = tmp('roots-'), a = join(box, 'tmp'), b = join(box, 'home');
  for (const d of [a, b]) for (const n of [`${TMP_MARK}old`, 'project']) mkdirSync(join(d, n), { recursive: true });
  assert.deepEqual(cleanTmpRoots([a, b, b], { now: Date.now() + 3 * 3600e3 }), { removed: 2, failed: 0, truncated: false });
  assert.deepEqual([readdirSync(a), readdirSync(b)], [['project'], ['project']]);
});

test('readInodes + evaluate: inode % from statfs, alert at the 85% threshold like the bytes check', () => {
  assert.deepEqual(readInodes('/', () => ({ files: 1000, ffree: 150 })), { pct: 85, free: 150 });
  assert.deepEqual(readInodes('/', () => ({ files: 0, ffree: 0 })), { pct: 0, free: 0 });
  assert.deepEqual(readInodes('/', () => { throw new Error('x'); }), { pct: 0, free: 0 });
  const hit = evaluate({ ...base, inodePct: 85, inodeFree: 150 }, cfg, false);
  assert.equal(hit[0].type, 'inode');
  assert.match(hit[0].what, /Inodes on \/ are 85% used \(150 free, limit 85%\)/);
  assert.equal(evaluate({ ...base, inodePct: 84, inodeFree: 160 }, cfg, false).length, 0);
});

test('cachedSize: a report size is walked once per DU_TTL_MS, then again after it expires', async () => {
  const { cachedSize, DU_TTL_MS } = await import('../scripts/health-watch.js');
  const cache = {}; let walks = 0; const walk = () => ++walks;
  assert.equal(cachedSize('du:/x', walk, 1000, cache), 1);
  assert.equal(cachedSize('du:/x', walk, 1000 + DU_TTL_MS - 1, cache), 1);
  assert.equal(cachedSize('du:/x', walk, 1000 + DU_TTL_MS, cache), 2);
  assert.equal(cachedSize('du:/y', walk, 0, null), 3);   // no cache: always fresh
});

// ---- worktree scan: which paths may be removed at all, and the guards that keep a live session alive
// The scan used to walk ~/vpt-* and ~/ghosty-* only, so it never saw the worktrees that hold the space. It now walks
// the REGISTERED worktrees of the repos the owner configured (state-dir config), bounded by the allowed roots.
import { tmp } from './helpers-tmp.js';

// A fake git: one entry per path, so the tests drive the scan without a real repository.
function fakeGit(spec) {
  const calls = [];
  const run = (cmd, args) => {
    calls.push(args.slice());
    const i = args.indexOf('-C');
    if (i < 0) return null;
    const e = spec[args[i + 1]], rest = args.slice(i + 2);
    if (!e) return null;
    if (rest[0] === 'rev-parse') {
      if (rest[1] === '--git-common-dir') return e.common;
      if (rest[1] === '--verify') return e.refs?.has(rest[3]) ? 'deadbeef' : null;
      if (rest[1] === '--abbrev-ref') return e.branch || 'HEAD';
      if (rest[1] === 'HEAD') return e.head || null;                     // the branch tip
      if (rest[1] && e.refs?.has(rest[1])) return e.target || null;      // the merge target's tip
    }
    if (rest[0] === 'worktree' && rest[1] === 'list') return e.list;
    if (rest[0] === 'status') return e.status;
    if (rest[0] === 'merge-base') return e.mergedRefs?.has(rest[3]) ? '' : null;
    if (rest[0] === 'reflog') return e.reflog || null;                   // branch reflog, newest entry first
    return null;
  };
  run.calls = calls;
  return run;
}

// A repo with a main worktree (a .git DIRECTORY) and linked worktrees (a .git FILE).
function makeRepo(root, name, worktrees = [], opts = {}) {
  const main = join(root, name), common = join(root, '.git', name);
  const refs = new Set(opts.refs || ['refs/remotes/origin/main']);
  const mergedRefs = new Set(opts.mergedRefs || ['refs/remotes/origin/main']);
  mkdirSync(join(main, '.git'), { recursive: true });
  const list = [`worktree ${main}\nHEAD aaa\nbranch refs/heads/main`];
  const spec = { [main]: { common, list: '', refs, mergedRefs, status: '', branch: 'main', head: 'aaa', target: 'aaa' } };
  for (const w of worktrees) {
    const p = join(main, w.name);
    mkdirSync(p, { recursive: true });
    writeFileSync(join(p, '.git'), `gitdir: ${common}/worktrees/${w.name}\n`);
    const branch = w.branch || 'feature';
    list.push(`worktree ${p}\nHEAD bbb\nbranch refs/heads/${branch}`);
    spec[p] = { common: `${common}/worktrees/${w.name}`, status: w.status ?? '', branch,
      head: w.head || 'bbb', target: w.target || 'aaa', reflog: w.reflog || null,
      refs, mergedRefs: new Set(w.mergedRefs ?? mergedRefs) };
  }
  spec[main].list = list.join('\n\n') + '\n';
  return { main, common, spec, paths: worktrees.map((w) => join(main, w.name)) };
}
const scanOf = (repos, cfg) => scanWorktrees({ cfg, run: fakeGit(Object.assign({}, ...repos.map((r) => r.spec))) });

test('T1 scan: a registered worktree whose name does not match the old ~/vpt-* ~/ghosty-* glob is found', () => {
  const root = tmp('hw-wt-');
  const a = makeRepo(root, 'alpha', [{ name: 'virtualpytest-ui-sunrise' }]);
  const scan = scanOf([a], { worktreeRepos: { alpha: a.main }, worktreeRoots: [root] });
  assert.ok(!/^(vpt-|ghosty-)/.test('virtualpytest-ui-sunrise'), 'the old glob never visited this name');
  assert.deepEqual(scan.candidates.map((w) => w.dir), [join(a.main, 'virtualpytest-ui-sunrise')]);
});

test('T2 live: exact match, sub-directory and a pane path ending in " (deleted)" all count as live', () => {
  const root = tmp('hw-wt-');
  const dir = join(root, 'wt-live');
  mkdirSync(dir, { recursive: true });
  assert.equal(worktreeIsLive(dir, { panes: [{ path: dir }] }), true, 'exact match');
  assert.equal(worktreeIsLive(dir, { panes: [{ path: join(dir, 'sub') }] }), true, 'sub-directory');
  assert.equal(worktreeIsLive(dir, { panes: [{ path: dir + ' (deleted)' }] }), true,
    'tmux appends " (deleted)" to the cwd of a session whose directory was deleted and recreated under it');
  assert.equal(worktreeIsLive(dir, { panes: [{ path: join(root, 'other') }] }), false);
  assert.equal(worktreeIsLive(dir, { panes: [{ path: dir + '-sibling' }] }), false, 'a name prefix is not inside it');
  assert.equal(worktreeIsLive(dir, { claude: [{ alive: true, cwd: dir + ' (deleted)' }] }), true);
  assert.equal(worktreeIsLive(dir, { claude: [{ alive: false, cwd: dir }] }), false, 'a dead session is not live');
  assert.equal(worktreeIsLive(dir, { procCwds: [{ pid: 1, cwd: join(dir, 'sub') }] }), true,
    'any live process whose /proc cwd is inside the worktree');
  assert.equal(stripDeletedSuffix('/x/y (deleted)'), '/x/y');
});

test('T2 scan: a worktree whose pane path ends in " (deleted)" is live-session, never removable', () => {
  const root = tmp('hw-wt-');
  const a = makeRepo(root, 'alpha', [{ name: 'wt-live' }]);
  const dir = join(a.main, 'wt-live');
  const scan = scanOf([a], { worktreeRepos: { alpha: a.main }, worktreeRoots: [root] });
  assert.equal(scan.candidates[0].kind, 'removable', 'without a session it is removable');
  const live = scanWorktrees({ cfg: { worktreeRepos: { alpha: a.main }, worktreeRoots: [root] },
    panes: [{ name: 'sess', pid: 1, path: dir + ' (deleted)' }], run: fakeGit(a.spec) });
  assert.equal(live.candidates[0].kind, 'live-session', 'the running session keeps the directory');
  assert.equal(live.candidates[0].liveSession, true);
});

test('T3 scope: a repo that is not configured is never enumerated, and a path outside the allowed roots is never a candidate', () => {
  const root = tmp('hw-wt-');
  const a = makeRepo(root, 'alpha', [{ name: 'wt-inside' }]);
  const b = makeRepo(root, 'beta', [{ name: 'wt-other' }]);
  const only = scanOf([a, b], { worktreeRepos: { alpha: a.main }, worktreeRoots: [root] });
  assert.deepEqual(only.candidates.map((w) => w.name), ['wt-inside']);
  assert.ok(!only.notConsidered.some((x) => x.name === 'wt-other'), 'an unconfigured repo is never enumerated');
  const both = scanOf([a, b], { worktreeRepos: { alpha: a.main, beta: b.main }, worktreeRoots: [join(root, 'alpha')] });
  assert.deepEqual(both.candidates.map((w) => w.name), ['wt-inside'], 'outside the allowed roots is never a candidate');
  assert.ok(both.notConsidered.some((x) => x.name === 'wt-other' && /outside the allowed roots/.test(x.reason)));
  assert.equal(configRepos({ worktreeRepos: { alpha: 'relative/path' } }).length, 0, 'only absolute repo paths');
  assert.deepEqual(configRoots({ worktreeRoots: ['/a', 'relative'] }), ['/a']);
});

test('T4 the main worktree of a repo is never removable', () => {
  const root = tmp('hw-wt-');
  const a = makeRepo(root, 'alpha', [{ name: 'wt-a' }]);
  const scan = scanOf([a], { worktreeRepos: { alpha: a.main }, worktreeRoots: [root] });
  assert.ok(!scan.candidates.some((w) => w.dir === a.main), 'the main worktree is not a candidate');
  assert.ok(scan.notConsidered.some((x) => x.dir === a.main && /main worktree/.test(x.reason)));
});

test('T5 merge target: origin/main when the repo has it, the local main otherwise, and the ref is reported', () => {
  const root = tmp('hw-wt-');
  const a = makeRepo(root, 'alpha', [
    { name: 'wt-merged', mergedRefs: ['refs/remotes/origin/main'] },   // merged upstream, stale local main
    { name: 'wt-unmerged', mergedRefs: [] },
  ], { refs: ['refs/remotes/origin/main', 'refs/heads/main'] });
  const scan = scanOf([a], { worktreeRepos: { alpha: a.main }, worktreeRoots: [root] });
  const by = Object.fromEntries(scan.candidates.map((w) => [w.name, w]));
  assert.equal(by['wt-merged'].kind, 'removable', 'merged into origin/main, not into the stale local main');
  assert.equal(by['wt-merged'].mergedRef, 'origin/main');
  assert.equal(by['wt-unmerged'].kind, 'unmerged');
  const b = makeRepo(root, 'beta', [{ name: 'wt-local', mergedRefs: ['refs/heads/main'] }],
    { refs: ['refs/heads/main'], mergedRefs: ['refs/heads/main'] });
  const scan2 = scanOf([b], { worktreeRepos: { beta: b.main }, worktreeRoots: [root] });
  assert.equal(scan2.candidates[0].kind, 'removable', 'no origin/main: the local main is the fallback');
  assert.equal(scan2.candidates[0].mergedRef, 'main');
  const report = worktreeReport(scan2, { du: () => 1024 });
  assert.match(report, /beta: merge target main/, 'the report says which ref was used');
  assert.match(report, /\| main \| yes \|/, 'the table says which ref was used');
  assert.equal(mergeTarget(fakeGit(b.spec), b.main).name, 'main');
});

test('T6 dry run: nothing is removed and the report states the not-considered count and bytes', () => {
  const root = tmp('hw-wt-');
  const a = makeRepo(root, 'alpha', [{ name: 'wt-a' }]);
  const scan = scanOf([a], { worktreeRepos: { alpha: a.main }, worktreeRoots: [root] });
  assert.equal(scan.candidates.filter((w) => w.kind === 'removable').length, 1);
  const log = [];
  runOptionalFixes({ cfg: { fixLevel: 'cleanup+worktrees' }, dryRun: true, wts: scan.candidates, log }, []);
  assert.match(log.join('\n'), /WOULD remove worktree/, 'the dry run only reports');
  assert.ok(existsSync(join(a.main, 'wt-a')), 'the dry run removed nothing');
  const report = worktreeReport(scan, { du: () => 4096 });
  assert.match(report, /not considered: 1 worktrees, 4 MB/, 'the blind spot is visible: count and bytes');
  assert.match(report, /not considered \| repo \| reason \| size/);
});

test('T7 a worktree whose only content is ignored files is not removable, and the report says so', () => {
  const root = tmp('hw-wt-');
  // E37: the guard is about the CONTENT, not the mere presence of an ignored file. A note or a .env is not
  // build output and keeps the worktree; build output alone does not (test/health-watch-reclaim.test.js).
  const a = makeRepo(root, 'alpha', [{ name: 'wt-ignored', status: '!! notes.md\n' }]);
  const scan = scanOf([a], { worktreeRepos: { alpha: a.main }, worktreeRoots: [root] });
  const w = scan.candidates[0];
  assert.equal(w.clean, true, 'nothing tracked or untracked is modified');
  assert.equal(w.ignoredFiles, 1);
  assert.equal(w.ignoredOnlyBuildArtifacts, false);
  assert.equal(w.kind, 'ignored-files', 'git worktree remove would delete ignored files silently');
  assert.notEqual(w.kind, 'removable');
  const report = worktreeReport(scan, { du: () => 1 });
  assert.match(report, /ignored-files/);
  assert.match(report, /\| 1 \| origin\/main \| yes \| no \| ignored-files \|/, 'the ignored file count is in the table');
});

test('T8 an unstarted branch is not merged: a branch with no commits of its own is never removable', () => {
  const root = tmp('hw-wt-');
  const a = makeRepo(root, 'alpha', [
    { name: 'wt-unstarted', reflog: 'bbb\n' },      // created from main, never committed: HEAD is the fork point
    { name: 'wt-started', reflog: 'bbb\naaa\n' },   // created from main, one commit of its own, already in origin/main
    { name: 'wt-no-reflog', head: 'aaa' },          // no reflog: HEAD is the merge target's own tip
  ]);
  const scan = scanOf([a], { worktreeRepos: { alpha: a.main }, worktreeRoots: [root] });
  const by = Object.fromEntries(scan.candidates.map((w) => [w.name, w]));
  assert.equal(by['wt-unstarted'].merged, false, 'a branch with no commits of its own is unstarted, not merged');
  assert.equal(by['wt-unstarted'].kind, 'unstarted');
  assert.notEqual(by['wt-unstarted'].kind, 'removable', 'the E51 case: clean + ancestor of origin/main is not enough');
  assert.equal(by['wt-started'].merged, true, 'a branch with a commit of its own, already in origin/main, is merged');
  assert.equal(by['wt-started'].kind, 'removable', 'a merged branch with work of its own is still reclaimed');
  assert.equal(by['wt-no-reflog'].merged, false, 'without a reflog, HEAD == the merge target tip is unstarted too');
  assert.equal(by['wt-no-reflog'].kind, 'unstarted');
});

test('T9 a worktree with recent activity is never removable, even when it is clean and merged', () => {
  const root = tmp('hw-wt-');
  const a = makeRepo(root, 'alpha', [{ name: 'wt-fresh' }]);
  // the worktree's own git metadata exists and was just written: its owner has not written a file yet
  const gd = join(a.common, 'worktrees', 'wt-fresh');
  mkdirSync(gd, { recursive: true });
  writeFileSync(join(gd, 'HEAD'), 'ref: refs/heads/feature\n');
  writeFileSync(join(gd, 'index'), '');
  const cfg = { worktreeRepos: { alpha: a.main }, worktreeRoots: [root] };
  const w = scanOf([a], cfg).candidates[0];
  assert.equal(w.clean, true, 'nothing tracked is modified');
  assert.equal(w.merged, true, 'clean and merged: only the activity rule can stop it');
  assert.equal(w.recentActivity, true);
  assert.equal(w.kind, 'recent-activity');
  assert.notEqual(w.kind, 'removable', 'the E51 case: a live agent had not written its first file');
  // an abandoned worktree is still reclaimed: the window is a delay, not a reaper shutdown
  const old = new Date(Date.now() - 60 * 60000);
  utimesSync(join(gd, 'index'), old, old);
  utimesSync(join(gd, 'HEAD'), old, old);
  const stale = scanOf([a], cfg).candidates[0];
  assert.equal(stale.recentActivity, false, 'no activity for an hour');
  assert.equal(stale.kind, 'removable', 'an abandoned worktree is still reclaimed');
  // the window is configurable next to diskPct/fixLevel
  const zero = scanOf([a], { ...cfg, worktreeActiveMin: 0 }).candidates[0];
  assert.equal(zero.recentActivity, false, 'a window of 0 protects nothing');
  assert.equal(zero.kind, 'removable');
  assert.ok(DEFAULT_CONFIG.worktreeActiveMin > 0, 'the default lives in the repo, not only in the state-dir config');
});

test('T10 live: an agent that works in a worktree from another directory is live', () => {
  const root = tmp('hw-wt-');
  const dir = join(root, 'wt-agent');
  mkdirSync(dir, { recursive: true });
  assert.equal(worktreeIsLive(dir, { procArgs: [{ pid: 5, args: 'git -C ' + dir + ' status' }] }), true,
    'a running git command against the worktree');
  assert.equal(worktreeIsLive(dir, { procArgs: [{ pid: 5, args: 'mcode exec --cwd ' + dir }] }), true,
    'an agent started in the worktree');
  assert.equal(worktreeIsLive(dir, { procArgs: [{ pid: 5, args: 'mcode exec --cwd=' + dir }] }), true,
    'the same, as --cwd=<dir>');
  assert.equal(worktreeIsLive(dir, { procArgs: [{ pid: 5, args: 'node --test' }] }), false);
  assert.equal(worktreeIsLive(dir, { procArgs: [{ pid: 5, args: 'git -C ' + dir + '-other status' }] }), false,
    'a sibling directory is not this worktree');
  assert.equal(worktreeIsLive(dir, { procFds: [{ pid: 6, fd: '3', path: join(dir, 'src/app.js') }] }), true,
    'a process holds a file of the worktree open');
  assert.equal(worktreeIsLive(dir, { procFds: [{ pid: 6, fd: '3', path: join(root, 'other/x') }] }), false);
});

test('T10 scan: a worktree an agent works in from another directory is live-session, never removable', () => {
  const root = tmp('hw-wt-');
  const a = makeRepo(root, 'alpha', [{ name: 'wt-agent' }]);
  const dir = join(a.main, 'wt-agent');
  const scan = scanWorktrees({ cfg: { worktreeRepos: { alpha: a.main }, worktreeRoots: [root] },
    procArgs: [{ pid: 7, args: 'git -C ' + dir + ' status --porcelain' }], run: fakeGit(a.spec) });
  assert.equal(scan.candidates[0].liveSession, true);
  assert.equal(scan.candidates[0].kind, 'live-session');
  assert.equal(scan.candidates[0].why, 'a live session is using it');
});

test('T11 the report names the criterion that kept a worktree', () => {
  const root = tmp('hw-wt-');
  const a = makeRepo(root, 'alpha', [{ name: 'wt-unstarted', reflog: 'bbb\n' }]);
  const scan = scanOf([a], { worktreeRepos: { alpha: a.main }, worktreeRoots: [root] });
  const report = worktreeReport(scan, { du: () => 1024 });
  assert.match(report, /\| unstarted \| the branch has no commits of its own \|/,
    'the operator sees WHICH criterion failed, not only the flags');
});

test('helpers: worktree porcelain, proc cwds and the deleted suffix', () => {
  const list = parseWorktreePorcelain('worktree /a\nHEAD x\nbranch refs/heads/main\n\nworktree /b\nHEAD y\ndetached\n');
  assert.deepEqual(list, [{ path: '/a', branch: 'main', detached: false }, { path: '/b', branch: '', detached: true }]);
  const cwds = readProcCwds([{ pid: 7, mine: true }, { pid: 8, mine: false }],
    (p) => (p === '/proc/7/cwd' ? '/x/y (deleted)' : '/x/y'));
  assert.deepEqual(cwds, [{ pid: 7, cwd: '/x/y (deleted)' }], 'only own processes');
  const fds = readProcFds([{ pid: 7, mine: true }, { pid: 8, mine: false }],
    (p) => '/x/y', (p) => (p === '/proc/7/fd' ? ['3', '4'] : []));
  assert.deepEqual(fds, [{ pid: 7, fd: '3', path: '/x/y' }, { pid: 7, fd: '4', path: '/x/y' }], 'only own processes');
});

import { investigateDecision, NICE_PREFIX } from '../scripts/health-watch.js';
test('investigateDecision: unchanged issue is skipped for 30 min, worse / new / after 30 min / forced investigate', () => {
  const t0 = Date.parse('2026-11-24T17:00:00Z'), min = 60000;
  const disk = (sev) => ({ type: 'disk', key: 'disk', severity: sev });
  const last = { at: t0, issues: { disk: 85 } };
  const state = { issues: { 'health:disk': { at: t0, severity: 85 } } };
  const d = (o) => investigateDecision({ issues: [disk(85)], last, state, now: t0 + 5 * min, ...o });
  assert.equal(d({}).investigate, false, 'unchanged within 30 min');
  assert.equal(d({ issues: [disk(86)] }).investigate, false, '+1 point is not worse');
  assert.equal(d({ issues: [disk(87)] }).investigate, true, 'worse');
  assert.equal(d({ issues: [disk(85), { type: 'ram', key: 'ram', severity: 91 }] }).investigate, true, 'new key');
  assert.equal(d({ now: t0 + 30 * min }).investigate, true, 'after 30 min');
  assert.equal(d({ force: true }).investigate, true, 'forced');
  assert.equal(d({ last: undefined }).investigate, true, 'no previous investigation');
  assert.equal(d({ now: t0 + 6 * 3600000, last: { at: t0 + 6 * 3600000 - 5 * min, issues: { disk: 85 } } }).investigate, true, 'manager wake due (6 h debounce)');
  assert.equal(d({ issues: [{ type: 'load', key: 'load', severity: 11 }], last: { at: t0, issues: { load: 10 } }, state: { issues: { 'health:load': { at: t0 } } } }).investigate, false, '10 % rule for load');
  assert.deepEqual(NICE_PREFIX, ['nice', '-n', '19', 'ionice', '-c3']);
});

test('evaluate: CPU pressure with empty codebox slices is an issue; pressure alone, or working slices, is not', () => {
  const hot = { ...base, cpuPressure300: 62, codeboxSlicesActive: false };
  const got = evaluate(hot, cfg, false);
  assert.equal(got.length, 1); assert.equal(got[0].key, 'cpuslices'); assert.match(got[0].what, /placer/);
  assert.deepEqual(evaluate({ ...hot, codeboxSlicesActive: true }, cfg, false), []);
  assert.deepEqual(evaluate({ ...hot, codeboxSlicesActive: null }, cfg, false), [], 'no slices on this host: not an issue');
  assert.deepEqual(evaluate({ ...hot, cpuPressure300: 20 }, cfg, false), []);
});
test('readCpuPressure300 reads the some line', () => {
  assert.equal(readCpuPressure300('some avg10=67.55 avg60=59.94 avg300=60.69 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n'), 60.69);
  assert.equal(readCpuPressure300('garbage'), null);
});
