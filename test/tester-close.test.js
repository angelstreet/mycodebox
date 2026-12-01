// Tester close (owner 2026-11-30, tester-worker.js onClose): a tester whose verdict is recorded is closed through the normal guarded
// close path once its done has settled (round-done: done accepted, no suggestion open; or SETTLE_MAX_MS after the verdict); a later round
// at work (a goal taken after the verdict) or an open suggestion keeps it open. A refused close is handed back to the tester once and,
// still refused HANDBACK_MS later, raises one manager event. No finished tester stays open silently.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTesterWorker, testerName, testerBrief, CLOSE_AFTER_MS, HANDBACK_MS, SETTLE_MAX_MS } from '../tester-worker.js';

const RUNS_MS = 6 * 3600e3;   // tester-worker.js TESTER_RUNS_MS
import { createTasks } from '../tasks.js';
import { createGoalGate } from '../goal-check.js';
import { tmp } from './helpers-tmp.js';

const TASK = 'T-261130-abc123';
const PROOF = '1. screenshot /tmp/ok.png shows X';
const req = (x = {}) => ({ id: 'int-1a2290000000abcde', repo: 'mycodebox', branch: 'feat/x', state: 'deployed', deployScope: 'server', task: TASK, session: 'dev-1', mergeSha: 'a'.repeat(40), ...x });
const refused = (msg) => Object.assign(new Error(msg), { status: 409 });

async function world({ close, start, mode = () => 'live', verdict = 'pass', accepted, refusedDone } = {}) {
  const stateDir = tmp('tester-close-');
  const tasks = createTasks({ stateDir });
  let t = Date.parse('2026-11-30T12:00:00Z');
  const building = new Set(), unaccepted = [];
  const untested = [], closes = [], sent = [], events = [], silent = [], open = new Set(), goalAt = {}, openSugg = {}, doneAt = {}, idle = {};
  const w = createTesterWorker({ stateDir, mode, dirOf: () => '/tmp/checkout', now: () => t,
    goalOf: async () => ({ goal: 'G', parts: ['the page shows X'] }),
    startSession: async (o) => { await start?.(o, w, (ms) => { t += ms; }); open.add(o.name); goalAt[o.name] = new Date(t).toISOString(); },
    closeSession: async (name) => { closes.push(name); if (close) await close(name); open.delete(name); return { ok: true, name }; },
    sessionGone: async (name) => !open.has(name),
    goalAtOf: (name) => goalAt[name] || null, idleDoneAt: (name) => doneAt[name] || null, idleAt: (name) => idle[name] || null, onSilent: async (x) => { silent.push(x); }, openSuggestionsOf: (name) => openSugg[name] || 0,
    onCloseRefused: async (x) => { events.push(x); },
    buildingOf: (name) => building.has(name), onUnaccepted: async (x) => { unaccepted.push(x); },
    ...(accepted ? { doneAcceptedOf: (name, since) => accepted(name, since) } : {}),
    ...(refusedDone ? { doneRefusedOf: (name) => refusedDone(name) } : {}),
    onUntested: async (x) => { untested.push(x); }, openReopenOf: (task) => tasks.openReopen(task),
    sendToSession: async (n, text) => { sent.push([n, text]); },
    reopen: (task, o) => tasks.reopen(task, o), record: (task, kind, data) => tasks.record(task, kind, data), eventsOf: (task) => tasks.history(task), log: { error: () => {} } });
  const name = testerName(req());
  await w.onLane(req(), { final: true, state: 'deployed' });
  const tick = (ms) => { t += ms; };
  tick(60e3);
  if (verdict) {   // verdict: null = a tester that never gives one
    const body = { request: req().id, verdict, by: name, proof: PROOF, ...(verdict === 'reopen' ? { line: '1' } : {}) };
    const r = await w.verdict(body);
    assert.equal(r.status, 200, r.body.error);
  }
  tick(1000);                                                       // the done line comes after the verdict
  return { building, unaccepted, stateDir, w, tasks, untested, closes, sent, events, silent, idle, open, goalAt, openSugg, doneAt, now: () => t, tick, name, iso: () => new Date(t).toISOString() };
}

test('a settled verdict closes its tester through closeSession, once', async () => {
  const x = await world();
  x.tick(CLOSE_AFTER_MS);
  assert.deepEqual(await x.w.onClose(), []);                       // verdict alone: its done line and the reflection still to come
  x.tick(60e3);
  assert.ok(x.w.roundDone(x.name));                                 // the server: done accepted, no suggestion open
  await x.w.onClose();
  assert.deepEqual(x.closes, []);                                   // grace after the settle
  x.tick(CLOSE_AFTER_MS);
  const out = await x.w.onClose();
  assert.deepEqual(x.closes, [x.name]);
  assert.equal(out[0].kind, 'closed');
  assert.equal(out[0].how, 'closed');
  assert.ok(!x.open.has(x.name));
  x.tick(CLOSE_AFTER_MS);
  assert.deepEqual(await x.w.onClose(), []);                       // recorded: never tried again
  assert.deepEqual(x.closes, [x.name]);
});

test('reopen and found-bug verdicts close too; without a round-done the tester is closed SETTLE_MAX_MS after its verdict', async () => {
  const x = await world({ verdict: 'reopen' });
  x.tick(SETTLE_MAX_MS - 2000);                                     // the world already ticked 1 s past the verdict
  await x.w.onClose();
  assert.deepEqual(x.closes, []);
  x.tick(1000);
  await x.w.onClose();
  assert.deepEqual(x.closes, [x.name]);
  const y = await world();
  y.open.delete(y.name);
  y.tick(SETTLE_MAX_MS);
  assert.equal((await y.w.onClose())[0].how, 'gone');              // already ended: recorded gone, not closed
  assert.deepEqual(y.closes, []);
});

test('a later round at work (goal after the verdict) or an open suggestion keeps the tester open; its round-done closes it', async () => {
  const x = await world();
  x.openSugg[x.name] = 2;
  x.tick(SETTLE_MAX_MS * 3);
  await x.w.onClose();
  assert.deepEqual(x.closes, []);                                   // suggestions not answered yet
  x.openSugg[x.name] = 0;
  x.w.roundDone(x.name);                                            // answered yes ...
  x.tick(30e3);
  x.goalAt[x.name] = x.iso();                                       // ... and the approved items are its new goal
  x.tick(SETTLE_MAX_MS * 3);
  await x.w.onClose();
  assert.deepEqual(x.closes, []);                                   // a working session, not a finished tester
  assert.equal(x.sent.length, 0);                                   // and never handed back
  x.w.roundDone(x.name);                                            // that round done, nothing open
  x.tick(CLOSE_AFTER_MS);
  await x.w.onClose();
  assert.deepEqual(x.closes, [x.name]);
});

test('a refused close (409, unsaved work) is handed back once, then closed when the tester cleaned up', async () => {
  let dirty = true;
  const x = await world({ close: async () => { if (dirty) throw refused('refused: it has uncommitted or unmerged work'); } });
  x.w.roundDone(x.name);
  x.tick(CLOSE_AFTER_MS);
  const out = await x.w.onClose();
  assert.equal(out[0].kind, 'close-refused');
  const hand = x.sent.filter(([n]) => n === x.name);
  assert.equal(hand.length, 1);
  assert.match(hand[0][1], /uncommitted or unmerged work/);
  assert.match(hand[0][1], /waits in the integration lane, nothing to do/);
  x.tick(60e3);
  await x.w.onClose();
  assert.equal(x.sent.filter(([n]) => n === x.name).length, 1);     // one hand-back, not one per tick
  dirty = false;
  x.tick(60e3);
  assert.equal((await x.w.onClose())[0].kind, 'closed');
  assert.deepEqual(x.events, []);
});

test('still refused HANDBACK_MS after the hand-back: exactly one manager event, never a silent leftover', async () => {
  const x = await world({ close: async () => { throw refused('refused: it holds lease vpt-pi1/device1'); } });
  x.w.roundDone(x.name);
  x.tick(CLOSE_AFTER_MS);
  await x.w.onClose();
  x.tick(HANDBACK_MS - 1000);
  await x.w.onClose();
  assert.equal(x.events.length, 0);
  x.tick(1000);
  await x.w.onClose();
  x.tick(HANDBACK_MS);
  await x.w.onClose();
  assert.equal(x.events.length, 1);
  assert.equal(x.events[0].tester, x.name);
  assert.match(x.events[0].reason, /lease/);
  assert.ok(x.w.read().some((r) => r.kind === 'close-escalated' && r.tester === x.name));
});

test('a non-409 error retries on the next tick; roundDone ignores sessions that posted no verdict', async () => {
  let fail = true;
  const x = await world({ close: async () => { if (fail) throw new Error('tmux: server busy'); } });
  assert.equal(x.w.roundDone('tester-close'), null);
  assert.equal(x.w.roundDone('dev-1'), null);
  x.w.roundDone(x.name);
  x.tick(CLOSE_AFTER_MS);
  assert.deepEqual(await x.w.onClose(), []);
  assert.equal(x.sent.length, 0);                                   // not a refusal: no hand-back
  fail = false;
  assert.equal((await x.w.onClose())[0].kind, 'closed');
});

test('the brief tells the tester it is closed once its done is accepted', () => {
  assert.match(testerBrief(req(), { goal: 'G', parts: ['one'] }), /harness closes this session once your done is accepted/);
});

test('a tester resumed after its close is closed again after its new round-done', async () => {
  const x = await world();
  x.w.roundDone(x.name);
  x.tick(CLOSE_AFTER_MS);
  await x.w.onClose();
  assert.deepEqual(x.closes, [x.name]);
  x.open.add(x.name);                                               // resumed
  x.tick(CLOSE_AFTER_MS);
  await x.w.onClose();
  assert.deepEqual(x.closes, [x.name]);                             // still building: not closed again
  x.tick(60e3);
  x.w.roundDone(x.name);
  x.tick(CLOSE_AFTER_MS);
  await x.w.onClose();
  assert.deepEqual(x.closes, [x.name, x.name]);
});

// A tester that ships approved improvement code is a developer too (2026-11-30)
test('code a tester ships from an approved round gets its own tester; the ordinary testing round gets none', async () => {
  const x = await world();
  const own = (extra) => req({ session: x.name, mergeSha: 'b'.repeat(40), ...extra });
  const rows = () => x.w.read().filter((r) => r.kind === 'run' && r.developer === x.name);
  const testing = own({ id: 'int-2b3300000000aaaaa', task: 'T-261130-bbbbbb' });
  x.tasks.record(testing.task, 'goal', { session: x.name, source: 'cbsession' });             // its testing brief
  x.tasks.record(testing.task, 'goal', { session: 'dev-1', source: 'suggestions' });          // another session's round on the task is not its own
  assert.equal(await x.w.onLane(testing, { final: true }), null);
  assert.deepEqual(rows(), []);
  const built = own({ id: 'int-2b3300000000bbbbb', task: 'T-261130-cccccc' });
  x.tasks.record(built.task, 'goal', { session: x.name, source: 'suggestions' });
  const row = await x.w.onLane(built, { final: true });
  assert.equal(row.started, true);
  assert.notEqual(row.tester, x.name);
  // the new tester's own testing round is excluded again
  x.tasks.record('T-261130-dddddd', 'goal', { session: row.tester, source: 'cbsession' });
  assert.equal(await x.w.onLane(req({ id: 'int-2b3300000000ccccc', task: 'T-261130-dddddd', session: row.tester }), { final: true }), null);
  // a verdict whose run row was lost is still taken for such a request
  const lost = own({ id: 'int-2b3300000000ddddd', task: built.task });
  const y = createTesterWorker({ stateDir: tmp('tester-close-'), mode: () => 'live', requestOf: () => lost, eventsOf: (t) => x.tasks.history(t), record: () => null, log: { error: () => {} } });
  assert.equal((await y.verdict({ request: lost.id, verdict: 'pass', by: testerName(lost), proof: PROOF })).status, 200);
});

test('a tester whose own code is under test stays open, and after a reopen until its next accepted done', async () => {
  const x = await world();
  const built = req({ id: 'int-2b3300000000bbbbb', task: 'T-261130-cccccc', session: x.name, mergeSha: 'b'.repeat(40) });
  x.tasks.record(built.task, 'goal', { session: x.name, source: 'suggestions' });
  x.tick(60e3);
  const row = await x.w.onLane(built, { final: true });
  x.tick(1000);
  x.w.roundDone(x.name);                                           // its improvement round is done while the new tester still works
  x.tick(CLOSE_AFTER_MS);
  assert.deepEqual(await x.w.onClose(), []);
  const v = await x.w.verdict({ request: built.id, verdict: 'reopen', line: '1', by: row.tester, proof: PROOF });
  assert.equal(v.body.reopened, true);
  assert.ok(x.sent.some(([n]) => n === x.name));
  x.open.delete(row.tester);
  x.tick(SETTLE_MAX_MS * 2);                                       // the older round-done does not count any more
  assert.ok(!(await x.w.onClose()).some((r) => r.tester === x.name));
  assert.ok(!x.closes.includes(x.name));
  x.w.roundDone(x.name);                                           // answering an old suggestion writes one too: the reopen is still open
  x.tick(CLOSE_AFTER_MS);
  assert.ok(!(await x.w.onClose()).some((r) => r.tester === x.name));
  // fixed: the next tester passes, and no new round-done comes (the reflection is not asked again)
  const fix = { ...built, id: 'int-2b3300000000eeeee', mergeSha: 'c'.repeat(40) };
  const next = await x.w.onLane(fix, { final: true });
  x.tick(1000);
  await x.w.verdict({ request: fix.id, verdict: 'pass', by: next.tester, proof: PROOF });
  x.open.delete(next.tester);
  x.tick(SETTLE_MAX_MS - 1000);
  assert.ok(!(await x.w.onClose()).some((r) => r.tester === x.name));
  x.tick(2000);
  await x.w.onClose();
  assert.ok(x.closes.includes(x.name));
  assert.deepEqual(x.untested, []);
});

test('a builder whose tester gives no verdict stays open however long; the manager is told once; a verdict releases it', async () => {
  const x = await world();
  const built = req({ id: 'int-2b3300000000bbbbb', task: 'T-261130-cccccc', session: x.name, mergeSha: 'b'.repeat(40) });
  x.tasks.record(built.task, 'goal', { session: x.name, source: 'suggestions' });
  x.tick(60e3);
  const row = await x.w.onLane(built, { final: true });
  x.w.roundDone(x.name);
  x.tick(3600e3);
  await x.w.onClose();
  assert.deepEqual(x.untested, []);
  for (const h of [6, 24, 72]) { x.tick(h * 3600e3); await x.w.onClose(); await x.w.onClose(); }
  assert.ok(!x.closes.includes(x.name));
  assert.deepEqual(x.untested.map((u) => [u.request, u.why]), [[built.id, 'the tester gave no verdict']]);
  await x.w.verdict({ request: built.id, verdict: 'pass', by: row.tester, proof: PROOF });
  x.open.delete(row.tester);
  x.tick(SETTLE_MAX_MS);
  await x.w.onClose();
  assert.ok(x.closes.includes(x.name));
});

test('a failed start is told at once and holds the builder; only a later tester\'s verdict releases it', async () => {
  let fail = false;
  const x = await world({ start: () => { if (fail) throw new Error('cbsession timeout'); } });
  const build = (id) => req({ id, task: 'T-261130-cccccc', session: x.name, mergeSha: 'b'.repeat(40) });
  x.tasks.record('T-261130-cccccc', 'goal', { session: x.name, source: 'suggestions' });
  x.tick(60e3);
  const older = await x.w.onLane(build('int-2b3300000000bbbbb'), { final: true });
  fail = true;
  x.tick(60e3);
  await x.w.onLane(build('int-2b3300000000fffff'), { final: true });
  x.w.roundDone(x.name);
  await x.w.onClose();
  assert.deepEqual(x.untested.map((u) => [u.request, u.why]), [['int-2b3300000000fffff', 'the tester did not start: cbsession timeout']]);
  // the older tester answers late: it never saw the newer code
  x.tick(60e3);
  await x.w.verdict({ request: 'int-2b3300000000bbbbb', verdict: 'pass', by: older.tester, proof: PROOF });
  x.open.delete(older.tester);
  x.tick(72 * 3600e3);
  await x.w.onClose();
  assert.ok(!x.closes.includes(x.name));
  assert.equal(x.untested.length, 1);
  fail = false;
  const next = await x.w.onLane(build('int-2b3300000000eeeee'), { final: true });
  x.tick(1000);
  await x.w.verdict({ request: 'int-2b3300000000eeeee', verdict: 'pass', by: next.tester, proof: PROOF });
  x.open.delete(next.tester);
  x.tick(SETTLE_MAX_MS);
  await x.w.onClose();
  assert.ok(x.closes.includes(x.name));
});

test('a follow-up on an earlier task is tested against that task\'s lines, not the developer\'s current ones', async () => {
  const stateDir = tmp('tester-close-');
  const tasks = createTasks({ stateDir });
  let goal = { task: TASK, goal: 'old', parts: ['old line'] };
  const w = createTesterWorker({ stateDir, mode: () => 'live', dirOf: () => '/tmp/checkout', goalOf: async () => goal, startSession: async () => {},
    eventsOf: (t) => tasks.history(t), record: () => null, log: { error: () => {} } });
  await w.onLane(req(), { final: true });
  goal = { task: 'T-261130-fedcba', goal: 'new', parts: ['new line'] };
  const row = await w.onLane(req({ id: 'int-1a2290000000follow' }), { final: true });
  assert.deepEqual(row.lineTexts, ['old line']);
  tasks.record('T-261130-eeeeee', 'goal', { session: 'dev-1', goal: 'never tested' });
  const other = await w.onLane(req({ id: 'int-1a2290000000nevert', task: 'T-261130-eeeeee' }), { final: true });
  assert.deepEqual(other.lineTexts, ['never tested']);
  tasks.record('T-261130-dddddd', 'goal', { session: 'dev-1', goal: 'listed', lines: ['the old page shows Y', 'npm test passes'] });
  const listed = await w.onLane(req({ id: 'int-1a2290000000listed', task: 'T-261130-dddddd' }), { final: true });
  assert.deepEqual(listed.lineTexts, ['the old page shows Y', 'npm test passes']);
});

test('a tester idle on a done line after a later round closes 5 min later without a round-done', async () => {
  const x = await world();
  x.goalAt[x.name] = x.iso();                                       // approved suggestions: a later round
  x.tick(10 * 60e3);
  x.doneAt[x.name] = x.now();                                       // it ends on STATUS: done and goes idle; the reflection is never answered
  x.tick(CLOSE_AFTER_MS - 1000);
  await x.w.onClose();
  assert.deepEqual(x.closes, []);
  x.tick(1000);
  await x.w.onClose();
  assert.deepEqual(x.closes, [x.name]);
});

test('a done line older than the later round does not close the tester', async () => {
  const x = await world();
  x.doneAt[x.name] = x.now();
  x.tick(60e3);
  x.goalAt[x.name] = x.iso();                                       // a new round started after that done
  x.tick(CLOSE_AFTER_MS * 2);
  await x.w.onClose();
  assert.deepEqual(x.closes, []);
});

// suggestion 1 (2026-11-30): a tester that goes quiet with no verdict is nudged once at SETTLE_MAX_MS idle, then closed TESTER_RUNS_MS after its run.
test('a silent tester: one nudge and one event after 1 h idle, closed 6 h after its run', async () => {
  const x = await world({ verdict: null });
  x.idle[x.name] = x.now();
  x.tick(SETTLE_MAX_MS - 1000);
  await x.w.onClose();
  assert.equal(x.silent.length, 0); assert.ok(!x.sent.some(([n]) => n === x.name));
  x.tick(1000);
  await x.w.onClose();
  assert.equal(x.silent.length, 1); assert.equal(x.silent[0].closed, false); assert.equal(x.silent[0].tester, x.name);
  assert.equal(x.sent.filter(([n, t]) => n === x.name && /without a verdict/.test(t)).length, 1);
  x.tick(60e3);
  await x.w.onClose();
  assert.equal(x.silent.length, 1, 'nudged and flagged once'); assert.deepEqual(x.closes, []);
  x.tick(RUNS_MS);
  await x.w.onClose();
  assert.deepEqual(x.closes, [x.name]);
  assert.equal(x.silent.length, 2); assert.equal(x.silent[1].closed, true);
  x.tick(RUNS_MS);
  await x.w.onClose();
  assert.deepEqual(x.closes, [x.name], 'closed once');
});

// 2026-11-30: a quick tester posted its verdict while cbsession had not returned yet; the `started` row written after it hid the verdict,
// so the tester was told it had given none and the manager that the code was unjudged.
test('a verdict given while the start was still returning counts: no nudge, no close', async () => {
  const x = await world({ verdict: null, start: async (o, w, tick) => {
    tick(45e3);
    assert.equal((await w.verdict({ request: req().id, verdict: 'pass', by: o.name, proof: PROOF })).status, 200);
    tick(16e3);
  } });
  x.idle[x.name] = x.now();
  x.tick(SETTLE_MAX_MS);
  await x.w.onClose();
  x.tick(RUNS_MS);
  await x.w.onClose();
  assert.deepEqual(x.silent, []);
  assert.ok(!x.sent.some(([, t]) => /without a verdict/.test(t)));
});

test('a silent tester that is working is left alone', async () => {
  const x = await world({ verdict: null });
  x.tick(RUNS_MS * 2);   // idleAt null: it works
  await x.w.onClose();
  assert.equal(x.silent.length, 0); assert.deepEqual(x.closes, []);
});

test('a tester with a verdict is not treated as silent', async () => {
  const x = await world({ verdict: 'pass' });
  x.idle[x.name] = x.now();
  x.openSugg[x.name] = 1;   // its normal close is held: only the silent path could act
  x.tick(RUNS_MS * 2);
  await x.w.onClose();
  assert.equal(x.silent.length, 0); assert.deepEqual(x.closes, []);
});

// A builder (its goal is its approved suggestions) with the real goal check deciding whether its done is accepted
async function builder({ verdict = 'pass' } = {}) {
  let gate, shown = '';
  const x = await world({ verdict, accepted: (name, since) => gate.acceptedAfter(name, since), refusedDone: (name) => gate.refused(name, shown) });
  const goal = 'build the approved log line of the export page';
  gate = createGoalGate({ stateDir: x.stateDir, goalOf: async () => goal, partsOf: async () => ['the export page writes its log line'], now: x.now });
  x.tick(60e3);
  x.building.add(x.name); x.goalAt[x.name] = x.iso();
  x.done = async (text) => {   // the session ends a turn on this text, and the done check shows it to the goal gate
    x.tick(60e3); x.doneAt[x.name] = x.now(); shown = text;
    const d = await gate.evaluate({ name: x.name, text, doneAt: x.now() });
    if (d?.message) await gate.sent(x.name, d);
    return d;
  };
  x.idleFor = async (ms) => { x.tick(ms); await x.w.onClose(); await x.w.onClose(); };
  return x;
}
const BARE = 'STATUS: done — built it';
const PROVED = 'Goal: build the approved log line of the export page.\n1. the export page writes its log line: test/export.test.js passes, integration int-1a2290000000abcde\nSTATUS: done — built it';

test('a builder idle on a done that was not accepted stays open; the manager is told once; the accepted done releases it', async () => {
  const x = await builder();
  assert.equal((await x.done(BARE)).kind, 'ask');
  await x.idleFor(CLOSE_AFTER_MS);
  assert.deepEqual(x.closes, [], 'only asked');
  assert.equal((await x.done(BARE)).kind, 'reply-rejected');
  await x.idleFor(HANDBACK_MS - 5 * 60e3);
  assert.deepEqual(x.closes, [], 'rejected');
  assert.deepEqual(x.unaccepted, []);
  await x.idleFor(5 * 60e3);
  await x.idleFor(SETTLE_MAX_MS * 5);
  assert.deepEqual(x.closes, []);
  assert.deepEqual(x.unaccepted.map((u) => [u.tester, u.request]), [[x.name, req().id]]);
  assert.equal((await x.done(PROVED)).kind, 'accepted');   // the reflection is never answered
  await x.idleFor(CLOSE_AFTER_MS);
  assert.deepEqual(x.closes, [x.name]);
});

test('an acceptance of the round before does not release a builder; a later round-done does', async () => {
  const x = await builder();
  await x.done(BARE);
  assert.equal((await x.done(PROVED)).kind, 'accepted');
  x.tick(60e3);
  x.goalAt[x.name] = x.iso();                                       // a newer round of approved suggestions
  x.tick(60e3); x.doneAt[x.name] = x.now();
  await x.idleFor(SETTLE_MAX_MS);
  assert.deepEqual(x.closes, []);
  x.w.roundDone(x.name);
  await x.idleFor(CLOSE_AFTER_MS);
  assert.deepEqual(x.closes, [x.name]);
});

test('the hour after a verdict given later than the goal does not release a builder without an accepted done', async () => {
  const x = await builder({ verdict: null });
  x.tick(60e3);
  const v = await x.w.verdict({ request: req().id, verdict: 'pass', by: x.name, proof: PROOF });
  assert.equal(v.status, 200, v.body.error);
  await x.idleFor(SETTLE_MAX_MS);
  assert.deepEqual(x.closes, []);
  await x.done(BARE);
  assert.equal((await x.done(PROVED)).kind, 'accepted');
  await x.idleFor(CLOSE_AFTER_MS);
  assert.deepEqual(x.closes, [x.name]);
});

test('a verified done counts as accepted once the reflection question is sent', async () => {
  const x = await builder();
  x.tick(60e3); x.doneAt[x.name] = x.now();
  await x.idleFor(CLOSE_AFTER_MS);
  assert.deepEqual(x.closes, []);
  const gate = createGoalGate({ stateDir: tmp('tester-close-gate-'), goalOf: async () => 'G', now: x.now });
  const turn = { name: x.name, text: BARE, doneAt: x.now(), verified: true };
  const d = await gate.evaluate(turn);
  assert.equal(d.kind, 'reflect');
  assert.equal(await gate.acceptedAfter(x.name, x.now() - 1000), false, 'not sent yet');
  await gate.sent(x.name, d);
  assert.equal(await gate.acceptedAfter(x.name, x.now() - 1000), true);
  assert.equal(await gate.acceptedAfter(x.name, x.now()), false, 'a done no later than the goal is the round before');
});

test('after the reflection question, a later done the checks refuse does not release the builder; a clean one does', async () => {
  const x = await builder();
  const CLEAN = 'Verification:\n1. pass — test/export.test.js passes, integration int-1a2290000000abcde\nSTATUS: done — built it · closing review: docs none needed · leftovers none · unverified none · bugs: none';
  await x.done(BARE);
  assert.equal((await x.done(CLEAN)).reflect, true);                // accepted, and the reflection question is asked
  await x.done(CLEAN.replace('leftovers none', 'leftovers the export test is still to write'));
  await x.idleFor(CLOSE_AFTER_MS);
  await x.idleFor(SETTLE_MAX_MS);
  assert.deepEqual(x.closes, []);
  await x.done(CLEAN);
  await x.idleFor(CLOSE_AFTER_MS);
  assert.deepEqual(x.closes, [x.name]);
});

test('underway(): a tester is listed from its start until its verdict, for the top bar', async () => {
  const x = await world({ verdict: null });
  assert.deepEqual(x.w.underway().testers.map((t) => [t.tester, t.developer, t.repo, t.request]), [[x.name, 'dev-1', 'mycodebox', req().id]]);
  assert.equal((await x.w.verdict({ request: req().id, verdict: 'pass', by: x.name, proof: PROOF })).status, 200);
  assert.deepEqual(x.w.underway(), { testers: [], waiting: [] });
});

test('underway(): a queued tester of a repo switched off since is not listed as waiting', async () => {
  let off = false;
  const x = await world({ verdict: null, mode: () => (off ? 'off' : 'live') });
  appendFileSync(x.w.file, `${JSON.stringify({ kind: 'wait-load', at: '2026-11-30T12:00:00.000Z', request: 'int-queued', repo: 'mycodebox', lane: { session: 'dev-2' } })}\n`);
  assert.deepEqual(x.w.underway().waiting.map((w) => w.request), ['int-queued']);
  off = true;
  assert.deepEqual(x.w.underway().waiting, []);
});

// bug-7732fd41: testers switched off for the repo since the run started
async function offRepoWorld({ repo = 'mycodebox', devOpen = false } = {}) {
  let off = false;
  const x = await world({ mode: (r) => (off && r === 'mycodebox' ? 'off' : 'live') });
  const built = req({ id: 'int-2b3300000000bbbbb', repo, task: 'T-261130-cccccc', session: x.name, mergeSha: 'b'.repeat(40) });
  x.tasks.record(built.task, 'goal', { session: x.name, source: 'suggestions' });
  x.tick(60e3);
  const row = await x.w.onLane(built, { final: true });
  off = true;
  if (devOpen) x.open.add(x.name); else x.open.delete(x.name);
  const runs = () => readFileSync(join(x.stateDir, 'tester', 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.request === built.id);
  return { ...x, built, row, runs, switchOn: () => { off = false; } };
}

test('testers off for the repo: no unjudged wake, open or closed developer; the run is recorded as not judged, never as passed', async () => {
  for (const devOpen of [false, true]) {
    const x = await offRepoWorld({ devOpen });
    x.tick(RUNS_MS);
    await x.w.onClose();
    await x.w.onClose();
    assert.deepEqual(x.untested, []);
    const rows = x.runs();
    assert.deepEqual(rows.filter((r) => r.kind === 'unjudged').map((r) => [r.developer, !!r.quiet]), [[x.name, true]]);
    assert.ok(!rows.some((r) => r.kind === 'verdict'));
    assert.ok(!x.tasks.history(x.built.task).some((e) => e.kind === 'tested'));
  }
});

test('testers switched on again: a closed developer stays quiet; an open one is held again, so the manager is told once', async () => {
  const x = await offRepoWorld();
  x.tick(RUNS_MS);
  await x.w.onClose();
  x.switchOn();
  await x.w.onClose();
  assert.deepEqual(x.untested, []);
  x.open.add(x.name);
  await x.w.onClose();
  await x.w.onClose();
  assert.deepEqual(x.untested.map((u) => u.request), [x.built.id]);
});

test('testers off for the repo: unjudged code does not hold a finished developer open; an unfinished one stays', async () => {
  const x = await offRepoWorld({ devOpen: true });
  x.openSugg[x.name] = 1;
  x.w.roundDone(x.name);
  x.tick(CLOSE_AFTER_MS);
  await x.w.onClose();
  assert.ok(!x.closes.includes(x.name));
  x.openSugg[x.name] = 0;
  await x.w.onClose();
  assert.ok(x.closes.includes(x.name));
  assert.deepEqual(x.untested, []);
});

test('testers off for the repo: a tester still queued for a restart does not hold its developer', async () => {
  let off = false;
  const x = await world({ mode: () => (off ? 'off' : 'live') });
  const dir = join(x.stateDir, 'tester', 'runs.jsonl');
  appendFileSync(dir, JSON.stringify({ at: x.iso(), kind: 'wait-load', request: 'int-2b3300000000bbbbb', task: 'T-261130-cccccc',
    lane: { id: 'int-2b3300000000bbbbb', repo: 'mycodebox', session: x.name } }) + '\n');
  x.w.roundDone(x.name);
  x.tick(CLOSE_AFTER_MS);
  await x.w.onClose();
  assert.ok(!x.closes.includes(x.name));                           // testers on: it waits for its tester
  off = true;
  await x.w.onClose();
  assert.ok(x.closes.includes(x.name));
});

test('the unjudged wake and the hold stay for virtualpytest', async () => {
  const x = await offRepoWorld({ repo: 'virtualpytest', devOpen: true });
  x.w.roundDone(x.name);
  x.tick(RUNS_MS);
  await x.w.onClose();
  await x.w.onClose();
  assert.deepEqual(x.untested.map((u) => [u.request, u.developer]), [[x.built.id, x.name]]);
  assert.ok(!x.closes.includes(x.name));
});

test('a silent tester of a repo with testers off wakes nobody and is still closed; virtualpytest tells the manager', async () => {
  for (const [o, told] of [[{}, []], [{ devOpen: true }, []], [{ repo: 'virtualpytest' }, [false, true]]]) {
    const x = await offRepoWorld(o);
    x.idle[x.row.tester] = x.now();
    x.tick(SETTLE_MAX_MS);
    await x.w.onClose();
    x.tick(RUNS_MS);
    await x.w.onClose();
    assert.ok(x.closes.includes(x.row.tester), JSON.stringify(o));
    const nudge = x.sent.find(([n, text]) => n === x.row.tester && /without a verdict/.test(text))[1];
    assert.match(nudge, told.length ? /tells the manager the code is unjudged/ : /stays recorded as not judged/);
    assert.deepEqual(x.silent.filter((s) => s.tester === x.row.tester).map((s) => s.closed), told, JSON.stringify(o));
    assert.deepEqual(x.runs().filter((r) => ['silent', 'closed'].includes(r.kind)).map((r) => r.kind), ['silent', 'closed']);
  }
});
