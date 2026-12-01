// A task lands in several requests (2026-11-30): while one is queued, running or returned, the tester holds the lines that need it;
// they reopen nothing, the developer is told, and they are tested once everything has landed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTesterWorker, openParts, partSince, abandonedWhy, testerBrief, testerName } from '../tester-worker.js';
import { createTasks, pendingHolds } from '../tasks.js';
import { checkDated } from '../scripts/dated-tasks-check.js';
import { tmp } from './helpers-tmp.js';

const TASK = 'T-261130-abc123';
const LINES = ['the page shows X on live dev', 'npm test passes', 'the docs name X'];
const FINAL = { final: true };
const req = (n, x = {}) => ({ id: `int-1a2290000000abcd${n}`, repo: 'mycodebox', branch: `feat/part-${n}`, state: 'deployed', deployScope: 'server', task: TASK, session: 'dev-1', mergeSha: 'a'.repeat(40), ...x });
const DOCS = (n, x = {}) => req(n, { state: 'returned', deployScope: null, mergeSha: null, reason: 'merge conflict in docs/MAP.md', ...x });

const world = (extra = {}) => {
  const stateDir = tmp('tester-');
  let t = Date.parse('2026-11-30T10:00:00Z');
  const clock = { now: () => t, tick: (ms) => { t += ms; } };
  const tasks = createTasks({ stateDir, now: clock.now });
  const lane = [];   // newest first, like integration-lane.js ofTask
  const started = [], sent = [];
  const w = createTesterWorker({ stateDir, now: clock.now, mode: () => 'live', dirOf: () => '/tmp/checkout',
    goalOf: async () => ({ goal: 'X ships', parts: LINES }),
    startSession: async (o) => { started.push(o); }, sendToSession: async (n, text) => { sent.push([n, text]); },
    reopen: (task, o) => tasks.reopen(task, o), record: (task, kind, data) => tasks.record(task, kind, data),
    deferredOf: (task) => tasks.deferred(task), everDeferred: (task) => tasks.everDeferred(task),
    requestsOf: () => lane, eventsOf: (task) => tasks.history(task), ...extra });
  const land = async (r) => { lane.unshift(r); const row = await w.onLane(r, FINAL); await w.onHeld(tasks.read()); return row; };
  const say = (r, b) => w.verdict({ request: r.id, by: testerName(r), proof: '1. screenshot /tmp/x.png 2. ok', ...b });
  return { w, tasks, lane, started, sent, clock, land, say };
};

test('open parts: the newest request of a branch counts; landed, cancelled, released and the tested one are not open', () => {
  const rows = [
    { id: 'i9', repo: 'm', branch: 'again', state: 'deployed' },
    { id: 'i8', repo: 'm', branch: 'q', state: 'queued' },
    { id: 'i7', repo: 'm', branch: 'run', state: 'running' },
    { id: 'i6', repo: 'v', branch: 'back', state: 'returned', reason: 'tests\nfailed' },
    { id: 'i5', repo: 'm', branch: 'again', state: 'returned' },
    { id: 'i4', repo: 'm', branch: 'df', state: 'deploy_failed' },
    { id: 'i3', repo: 'm', branch: 'red', state: 'merged_ci_red', deployScope: 'server' },
    { id: 'i2', repo: 'm', branch: 'gone', state: 'cancelled' },
    { id: 'i1', repo: 'm', branch: 'docs', state: 'merged' },
    { id: 'i0', repo: 'm', branch: 'sup', state: 'merged_ci_superseded', deployScope: 'server' },
  ];
  assert.deepEqual(openParts(rows).map((p) => p.id), ['i8', 'i7', 'i6', 'i4', 'i3']);
  assert.deepEqual(openParts(rows, { except: 'i8', released: ['i6'] }).map((p) => p.id), ['i7', 'i4', 'i3']);
  assert.equal(openParts(rows)[2].reason, 'tests failed');
  // a cancelled re-request does not hide the returned one under it
  assert.deepEqual(openParts([{ id: 'b', repo: 'm', branch: 'x', state: 'cancelled' }, { id: 'a', repo: 'm', branch: 'x', state: 'returned' }]).map((p) => p.id), ['a']);
});

test('open parts: merged with a deploy asked and none recorded is not landed; docs only, no deploy, or a repeat of a deployed commit are', () => {
  const m = (id, x = {}) => ({ id, repo: 'm', branch: id, state: 'merged', deployScope: 'server', ...x });
  const rows = [m('pending', { alreadyMerged: true, branchSha: 'b1', reason: 'deploy pending: server' }), m('error', { warning: 'lane error after push: boom' }),
    m('docs', { docsOnly: true }), m('none', { deployScope: null })];
  const open = openParts(rows);
  assert.deepEqual(open.map((p) => p.id), ['pending', 'error']);
  assert.match(open[0].reason, /^no server deploy recorded \(request the branch again with --deploy server\): deploy pending/);
  assert.match(open[1].reason, /lane error after push: boom/);
  // the newer "deploy pending" request no longer hides the failed deploy under it
  const again = { repo: 'm', branch: 'x', branchSha: 'b2', deployScope: 'server' };
  assert.deepEqual(openParts([m('new', { ...again, alreadyMerged: true }), { id: 'old', ...again, state: 'deploy_failed' }]).map((p) => p.id), ['new']);
  for (const scope of ['server', 'full']) assert.deepEqual(openParts([m('new', { ...again, alreadyMerged: true }), { id: 'old', ...again, state: 'deployed', deployScope: scope }]), [], scope);
  // the message follows the same rule: a failed redeploy of an already deployed commit has not landed
  for (const state of ['deploy_failed', 'returned_after_deploy', 'merged_ci_red']) {
    const l = [m('new', { ...again, state, alreadyMerged: true }), { id: 'old', ...again, state: 'deployed' }];
    assert.deepEqual(openParts(l).map((p) => p.id), ['new'], state);
    assert.match(partSince({ id: 'new', state: 'returned' }, l).sinceBrief, /^requested again since your brief/, state);
  }
  assert.match(partSince({ id: 'new', state: 'returned' }, [m('new', { ...again, alreadyMerged: true }), { id: 'old', ...again, state: 'deployed' }]).sinceBrief, /^has landed since your brief/);
  // another commit, or a deploy that does not cover the scope asked, proves nothing
  for (const other of [{ branchSha: 'b0' }, { deployScope: 'frontend' }]) {
    assert.deepEqual(openParts([m('new', { ...again, alreadyMerged: true }), { id: 'old', ...again, state: 'deployed', ...other }]).map((p) => p.id), ['new']);
  }
});

test('brief: lists the unlanded requests and how to hold a line; without one it says nothing about holding', async () => {
  const plain = testerBrief(req(1), { goal: 'G', parts: LINES });
  assert.doesNotMatch(plain, /NOT LANDED|--waiting/);
  const { lane, started, w } = world();
  lane.unshift(DOCS(0));
  lane.unshift(req(1));
  const row = await w.onLane(req(1), FINAL);
  assert.deepEqual(row.unlanded.map((p) => p.id), [DOCS(0).id]);
  const { readFileSync } = await import('node:fs');
  const brief = readFileSync(started[0].promptFile, 'utf8');
  assert.match(brief, /NOT LANDED YET.*\n- int-1a2290000000abcd0 \(mycodebox feat\/part-0\): returned, merge conflict in docs\/MAP\.md/);
  assert.match(brief, /Judge only what has landed[\s\S]*--waiting <n,n>[\s\S]*--landed-fault/);
});

test('reopen while a part is unlanded: refused without --landed-fault; with it the reopen goes through and says why', async () => {
  const { land, say, lane, tasks, sent, w } = world();
  lane.unshift(DOCS(0));
  await land(req(1));
  const no = await say(req(1), { verdict: 'reopen', line: '3' });
  assert.equal(no.status, 409);
  assert.match(no.body.error, /int-1a2290000000abcd0 .*returned.*--waiting 3.*--landed-fault/);
  assert.equal(tasks.openReopen(TASK), null);
  assert.equal(w.read().filter((x) => x.kind === 'verdict').length, 0);
  const yes = await say(req(1), { verdict: 'reopen', line: '1', landedFault: 'the landed page throws on load' });
  assert.equal(yes.body.reopened, true);
  assert.match(sent.at(-1)[1], /Wrong in what landed.*the landed page throws on load/);
});

test('a part that landed while the tester worked still needs the reason: the tester may have looked before it', async () => {
  const { land, say, lane } = world();
  lane.unshift(DOCS(0));
  await land(req(1));
  lane.unshift(req(2, { branch: 'feat/part-0', state: 'merged', deployScope: null }));
  assert.equal((await say(req(1), { verdict: 'reopen', line: '3' })).status, 409);
  assert.equal((await say(req(1), { verdict: 'pass', waiting: '3' })).status, 200);
});

// 2026-11-30: the refusal quoted "returned, tests red" from the brief while integrate status said "marked landed"
test('a brief part that changed since is named with its state of today, never the saved reason; what is refused stays the same', async () => {
  const red = { state: 'returned', reason: 'returned, tests red' };
  const cleared = { state: 'deployed', reason: null, clearedBy: { id: 'int-x' } };
  const cases = [
    ['marked landed', (lane) => Object.assign(lane.find((x) => x.id === DOCS(0).id), cleared), /counted because your brief listed it as not landed: int-1a2290000000abcd0 \(mycodebox feat\/part-0\): has landed since your brief \(now deployed, marked landed\)/],
    ['requested again and landed', (lane) => lane.unshift(req(2, { branch: 'feat/part-0' })), /abcd0 .*has landed since your brief as int-1a2290000000abcd2 \(now deployed\)/],
    ['docs only, its deploy skipped', (lane) => Object.assign(lane.find((x) => x.id === DOCS(0).id), { state: 'merged', reason: 'docs-only: deploy server skipped', deployScope: 'server', docsOnly: true }), /has landed since your brief \(now merged\)/],
    ['cancelled', (lane) => Object.assign(lane.find((x) => x.id === DOCS(0).id), { state: 'cancelled' }), /abcd0 .*: cancelled since your brief/],
  ];
  for (const [name, change, said] of cases) {
    const { land, say, lane, sent, w } = world();
    lane.unshift(DOCS(0, red));
    await land(req(1));
    change(lane);
    const no = await say(req(1), { verdict: 'reopen', line: '3' });
    assert.equal(no.status, 409, name);
    assert.match(no.body.error, said, name);
    assert.doesNotMatch(no.body.error, /tests red|not landed yet/, name);
    assert.deepEqual(no.body.unlanded.map((p) => [p.id, p.reason]), [[DOCS(0).id, undefined]], name);
    assert.equal(w.read().filter((x) => x.kind === 'verdict').length, 0, name);
    assert.equal((await say(req(1), { verdict: 'pass', waiting: '3' })).status, 200, name);
    const note = sent.find(([n, t]) => n === 'dev-1' && /did not judge/.test(t))[1];
    assert.match(note, /had not landed when it was briefed/, name);
    assert.match(note, /The server tests these lines in a later run\.$/, name);
    assert.doesNotMatch(note, /returned or failed one is yours/, name);
    assert.doesNotMatch(note, /tests red/, name);
  }
  assert.equal(partSince({ id: 'gone', state: 'returned', reason: 'tests red' }, []).sinceBrief, 'the lane does not list it now');
  // an old returned request whose branch landed since raises no new work; while something is open the sentence stays
  const work = [], sentTo = [];
  const c = world({ newWork: (n, why) => work.push(why), sendToSession: async (n, t) => { sentTo.push(t); } });
  c.lane.unshift(DOCS(0, red));
  await c.land(req(1));
  c.lane.unshift(req(2, { branch: 'feat/part-0' }));
  assert.equal((await c.say(req(1), { verdict: 'pass', waiting: '3' })).status, 200);
  assert.deepEqual(work, []);
  assert.doesNotMatch(sentTo.at(-1), /is yours/);
  const e = world();
  e.lane.unshift(DOCS(0, red));
  await e.land(req(1));
  assert.equal((await e.say(req(1), { verdict: 'pass', waiting: '3' })).status, 200);
  assert.match(e.sent.at(-1)[1], /A returned or failed one is yours: fix it and integrate request the same branch again/);
  // still open: today's reason, not the brief's; requested again and not landed: the newer request is what counts as open
  const a = world();
  a.lane.unshift(DOCS(0, red));
  await a.land(req(1));
  a.lane[a.lane.findIndex((x) => x.id === DOCS(0).id)].reason = 'merge conflict now';
  assert.match((await a.say(req(1), { verdict: 'reopen', line: '3' })).body.error, /^not landed yet: int-1a2290000000abcd0 .*returned, merge conflict now\. If line 3/);
  a.lane.unshift(req(2, { branch: 'feat/part-0', state: 'queued', mergeSha: null }));
  assert.match((await a.say(req(1), { verdict: 'reopen', line: '3' })).body.error,
    /^not landed yet: int-1a2290000000abcd2 .*queued\. counted because your brief listed it as not landed: int-1a2290000000abcd0 .*requested again since your brief as int-1a2290000000abcd2 \(now queued\)/);
});

test('--waiting: refused with nothing unlanded, a bad number, or a line that is also judged', async () => {
  const a = world();
  await a.land(req(1));
  assert.match((await a.say(req(1), { verdict: 'pass', waiting: '3' })).body.error, /nothing to wait for/);
  const b = world();
  b.lane.unshift(DOCS(0));
  await b.land(req(1));
  assert.match((await b.say(req(1), { verdict: 'pass', waiting: '9' })).body.error, /1 to 3/);
  assert.match((await b.say(req(1), { verdict: 'reopen', line: '3', waiting: '3', landedFault: 'the landed page throws' })).body.error, /not both/);
  assert.match((await b.say(req(1), { verdict: 'found-bug', bug: 'bug-0000aaaa', passed: '2', waiting: '2' })).body.error, /not both/);
});

test('held lines: recorded, the developer is told (returned part and reason), nothing is reopened, an older reopen of them stays', async () => {
  const { land, say, lane, tasks, sent } = world();
  tasks.reopen(TASK, { request: 'int-old', cause: 'tester', line: '3', lineText: LINES[2] });
  lane.unshift(DOCS(0));
  await land(req(1));
  const r = await say(req(1), { verdict: 'pass', waiting: '2,3' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.verdict.waiting, ['2', '3']);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 'dev-1');
  assert.match(sent[0][1], /line\(s\) 2, 3.*not a reopen[\s\S]*int-1a2290000000abcd0.*returned, merge conflict[\s\S]*integrate request the same branch/);
  assert.deepEqual(tasks.summary(TASK).tested.covered.map((c) => c.line), ['1']);
  assert.deepEqual(pendingHolds(tasks.read())[0].lines.map((l) => l.line), ['2', '3']);
  assert.equal(tasks.openReopen(TASK).line, '3');
});

// the notice is new work for an accepted developer only when a part is theirs to redo (final-accept.js laneAsksWork)
test('held lines: new work is raised before the wake for a returned or failed part, never for parts on their way', async () => {
  const tell = async (part) => {
    const order = [];
    const a = world({ newWork: (n, why) => order.push(['newWork', n, why]), sendToSession: async (n) => { order.push(['send', n]); } });
    a.lane.push(part);
    await a.land(req(1));
    assert.equal((await a.say(req(1), { verdict: 'pass', waiting: '3' })).status, 200);
    return order;
  };
  for (const part of [DOCS(2), req(2, { state: 'deploy_failed' }), req(2, { state: 'returned_after_deploy' })]) {
    const order = await tell(part);
    assert.deepEqual(order.map((o) => o.slice(0, 2)), [['newWork', 'dev-1'], ['send', 'dev-1']], part.state);
    assert.match(order[0][2], new RegExp(part.id));
  }
  for (const part of [req(2, { state: 'queued' }), req(2, { state: 'running' }), DOCS(2, { outcome: 'main_red' }), req(2, { state: 'merged_ci_red' })]) {
    assert.deepEqual((await tell(part)).map((o) => o[0]), ['send'], `${part.state} ${part.outcome || ''}`);
  }
});

test('judged later by the deploy of the last part: its tester gets every line, no second tester is started', async () => {
  const { land, say, lane, started, tasks, w, clock } = world();
  lane.unshift(DOCS(0));
  await land(req(1));
  await say(req(1), { verdict: 'pass', waiting: '3' });
  assert.equal(started.length, 1, 'nothing is started while the part is returned');
  clock.tick(60000);
  await land(req(2, { branch: 'feat/part-0' }));
  assert.equal(started.length, 2);
  assert.equal(new Set(w.read().filter((x) => x.kind === 'run').map((x) => x.request)).size, 2);
  await say(req(2), { verdict: 'pass' });
  assert.deepEqual(pendingHolds(tasks.read()), []);
  clock.tick(7 * 3600e3);
  assert.deepEqual(await w.onHeld(tasks.read()), []);
});

for (const [how, last] of [['docs only', () => req(2, { branch: 'feat/part-0', state: 'merged', deployScope: null, docsOnly: true })],
  ['cancelled', () => req(2, { branch: 'feat/other', state: 'cancelled' })]]) {
  test(`judged later when the last part ends ${how} (no deploy tester): one tester for the held lines`, async () => {
    const { land, say, lane, started, tasks, w, clock } = world();
    lane.unshift(how === 'cancelled' ? req(0, { branch: 'feat/other', state: 'queued' }) : DOCS(0));
    await land(req(1));
    await say(req(1), { verdict: 'pass', waiting: '3' });
    clock.tick(60000);
    if (how === 'cancelled') lane.splice(lane.findIndex((x) => x.branch === 'feat/other'), 1);   // the queued one becomes cancelled
    await land(last());
    assert.equal(started.length, 2);
    const again = { id: `${req(1).id}-parts` };
    assert.equal(started[1].name, testerName(again));
    assert.notEqual(started[1].name, started[0].name);
    assert.deepEqual(await w.onHeld(tasks.read()), [], 'once per held row');
    const { readFileSync } = await import('node:fs');
    assert.match(readFileSync(started[1].promptFile, 'utf8'), /Line\(s\) 3 were held by an earlier tester/);
    assert.equal((await say(again, { verdict: 'reopen', line: '3' })).body.reopened, true, 'judged like any line now');
    assert.deepEqual(pendingHolds(tasks.read()), []);
  });
}

test('a tester still at work is waited for; one silent past its time box is not', async () => {
  const { land, say, lane, started, tasks, w, clock } = world();
  lane.unshift(req(0, { branch: 'feat/b', state: 'queued' }));
  await land(req(1));
  clock.tick(60000);
  lane.splice(lane.findIndex((x) => x.branch === 'feat/b'), 1);
  await land(req(2, { branch: 'feat/b' }));   // its tester starts and has no verdict
  lane.unshift(req(3, { branch: 'feat/c', state: 'queued' }));
  await say(req(1), { verdict: 'pass', waiting: '3' });
  lane.shift();
  assert.deepEqual(await w.onHeld(tasks.read()), []);
  clock.tick(7 * 3600e3);
  assert.equal((await w.onHeld(tasks.read())).length, 1);
  assert.equal(started.length, 3);
});

test('release: the manager drops a part that will not come; the held lines are tested and a reopen needs no reason', async () => {
  const { land, say, lane, started, tasks, w } = world();
  lane.unshift(DOCS(0));
  await land(req(1));
  await say(req(1), { verdict: 'pass', waiting: '3' });
  const ask = (b) => w.defer({ request: req(1).id, by: 'manager-agent', session: 'mgr', ...b });
  assert.match(ask({ release: 'int-nope', why: 'the work moved elsewhere' }).body.error, /not an unlanded request/);
  assert.match(ask({ release: DOCS(0).id }).body.error, /why is required/);
  assert.equal(ask({ release: DOCS(0).id, why: 'the work moved elsewhere', session: 'dev-1' }).status, 403);
  assert.equal(ask({ release: DOCS(0).id, why: 'the work moved elsewhere' }).body.released, DOCS(0).id);
  await w.onHeld(tasks.read());
  assert.equal(started.length, 2);
  assert.equal((await say({ id: `${req(1).id}-parts` }, { verdict: 'reopen', line: '3' })).body.reopened, true);
});

test('daily check: a line still held after a day is a finding, a fresh or judged one is not', () => {
  const held = { at: '2026-11-28T10:00:00Z', task: TASK, kind: 'held', request: req(1).id, lines: [{ line: '3', text: LINES[2] }], parts: [{ id: DOCS(0).id, state: 'returned' }] };
  const now = Date.parse('2026-11-30T10:00:00Z');
  const [f] = checkDated({ events: [held], now, today: '2026-11-30' }).findings;
  assert.match(f.title, /line\(s\) 3 still wait/);
  assert.match(f.body, /--release/);
  assert.equal(checkDated({ events: [{ ...held, at: '2026-11-30T09:00:00Z' }], now, today: '2026-11-30' }).findings.length, 0);
  assert.equal(checkDated({ events: [held, { task: TASK, kind: 'tested', verdict: 'pass', covered: [{ line: '3', text: LINES[2] }] }], now, today: '2026-11-30' }).findings.length, 0);
});

// A held line waits on a request nobody may ever send again: the manager hears when the tester starts, not a day later.
test('a tester that starts with an abandoned-looking request flags it once, with the release command; nothing is released', async () => {
  const flagged = [], gone = new Set();
  const stateDir = tmp('tester-');
  const now = () => Date.parse('2026-11-30T12:00:00Z');
  const tasks = createTasks({ stateDir, now });
  const lane = [];
  const w = createTesterWorker({ stateDir, now, mode: () => 'live', dirOf: () => '/tmp/checkout', goalOf: async () => ({ goal: 'X ships', parts: LINES }),
    startSession: async () => {}, sendToSession: async () => {}, reopen: (task, o) => tasks.reopen(task, o), record: (task, kind, data) => tasks.record(task, kind, data),
    deferredOf: (task) => tasks.deferred(task), everDeferred: (task) => tasks.everDeferred(task), requestsOf: () => lane, eventsOf: (task) => tasks.history(task),
    sessionGone: async (n) => gone.has(n), onAbandoned: async (a) => { flagged.push(a); } });
  lane.push(DOCS(0, { endedAt: '2026-11-29T10:00:00Z' }), DOCS(2, { endedAt: '2026-11-30T11:30:00Z', session: 'dev-2' }), { ...req(3), state: 'queued', session: 'gone-dev' });
  gone.add('gone-dev');
  lane.unshift(req(1));
  await w.onLane(req(1), FINAL);
  assert.deepEqual(flagged.map((a) => a.part.id), [DOCS(0).id], 'fresh returns and queued requests are not flagged');
  assert.match(flagged[0].why, /returned 26 h ago/);
  assert.equal(flagged[0].command, `scripts/tester-defer --request ${req(1).id} --release ${DOCS(0).id} --why "<why it will not come>" --by manager-agent`);
  assert.equal(w.read().filter((x) => x.kind === 'release').length, 0);
  // the next tester of the task: the one already flagged is not repeated; a developer that is gone flags at once
  gone.add('dev-2');
  lane.unshift(req(4));
  await w.onLane(req(4), FINAL);
  assert.deepEqual(flagged.map((a) => a.part.id), [DOCS(0).id, DOCS(2).id]);
  assert.match(flagged[1].why, /dev-2 is gone/);
});

test('abandonedWhy: queued, running and just-returned requests are on their way; an unknown end time says nothing', () => {
  const now = Date.parse('2026-11-30T12:00:00Z'), old = '2026-11-30T05:00:00Z';
  assert.equal(abandonedWhy({ state: 'queued', session: 'd' }, { now, gone: true }), '');
  assert.equal(abandonedWhy({ state: 'running', session: 'd' }, { now, gone: true }), '');
  assert.equal(abandonedWhy({ state: 'returned', endedAt: '2026-11-30T11:00:00Z' }, { now }), '');
  assert.equal(abandonedWhy({ state: 'returned' }, { now }), '');
  assert.match(abandonedWhy({ state: 'deploy_failed', endedAt: old }, { now }), /deploy_failed 7 h ago/);
  assert.match(abandonedWhy({ state: 'returned', session: 'mgr', forSession: 'd', endedAt: old }, { now, gone: true }), /its session d is gone/);
});
