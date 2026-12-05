// suggestion 1 (2026-11-30): every done-check message waits MESSAGE_HOLD_MS after another message reached the session, not only the summary reminder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDoneCheck, unacceptedBody, MESSAGE_HOLD_MS } from '../done-check.js';
import { createGoalGate } from '../goal-check.js';
import { createSuggestions } from '../suggestions.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const REVIEW = 'closing review: docs none needed · leftovers none · unverified none';
const quiet = { error() {} };
function harness(t, extra, fixture) {
  const dir = makeTmp('done-check-hold-');
  // maxRetries: a tick's async log append can land while the dir is removed (ENOTEMPTY) — same guard as test/helpers-tmp.js
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const sent = [], clock = { at: Date.parse('2026-01-10T12:00:00Z'), heard: null };
  const make = (more) => createDoneCheck({ stateDir: dir, git: async () => { throw new Error('no git'); }, listDone: async () => [], listSessions: async () => [], now: () => clock.at,
    lastMessageAt: () => clock.heard, mode: () => 'live', log: quiet, pressure: () => ({ loadPerCore: 0.2, ramAvailPct: 60 }), send: async (n, text) => { sent.push([n, text]); }, ...more });
  if (fixture) return { sent, clock, ready: fixture({ dir, now: () => clock.at }).then(make) };
  return { w: make(extra), sent, clock };
}

// One case per reminder: [what its text must say, the done-check options that trigger it]. The text match matters: a
// fixture that sets off another reminder first (the old "leftovers" one sent the closing-review reminder) must fail.
const OK = `${REVIEW} · bugs: none`;
const PROVEN = `Verification:\n1. pass — int-0000000000000001\n\nSTATUS: done — x · goal: achieved · evidence: int-0000000000000001 · ${OK}`;
const done = (text, extra = {}) => ({ listDone: async () => [{ name: 'a', cwd: '/nowhere', text }], ...extra });
const stopped = (text) => ({ listDone: async () => [], listBlocked: async () => [{ name: 'a', text }], blockedMode: () => 'live' });
const dirtyGit = async (cwd, args) => {
  if (args[0] === 'rev-parse' && args[1] === '--path-format=absolute') return args[2] === '--git-dir' ? '/r/.git/worktrees/w\n' : '/r/.git\n';
  if (args[0] === 'rev-parse' && args[1] === '-q') { if (args[3] === 'origin/main') return 'abc\n'; throw new Error('no ref'); }
  if (args[0] === 'rev-parse') return 'feat-x\n';
  return args[0] === 'status' ? ' M src/x.js\n' : '';
};
const merged = [{ id: 'int-1', repo: 'virtualpytest', branch: 'feat/x', files: ['backend/a.py'], subjects: ['feat: x'] }];   // a release note is owed by VirtualPyTest only (owner 2026-12-03)
const mergedUi = [{ id: 'int-2', repo: 'mycodebox', branch: 'feat/y', files: ['public/app.js', 'docs/RELEASE-NOTES.md'], subjects: ['feat: add a button'],
  patch: '+  const el = document.createElement("button"); el.onclick = () => save();', mergedAt: '2026-01-10T10:00:00Z', deployedAt: '2026-01-10T10:05:00Z' }];
const gateIn = (dir, now, extra) => createGoalGate({ stateDir: dir, now, goalOf: async () => 'make the thing work', log: quiet, ...extra });

const REMINDERS = {
  'git disagrees': [/git disagrees/, () => done('STATUS: done — x', { git: dirtyGit })],
  'ship offer': [/integrate request/, () => done('Nothing is committed. Want me to commit and push this?', { git: dirtyGit })],
  'closing review': [/has no closing review/, () => done('STATUS: done — fixed')],
  'bugs field': [/has no bugs field/, () => done(`STATUS: done — fixed · ${REVIEW}`)],
  leftovers: [/not an end state/, () => done('STATUS: not fully confirmed: live replay of the second page')],
  'done but not achieved': [/goal was not achieved/, () => done(`STATUS: done — goal not met, no v3 was built · ${OK}`)],
  'proof without evidence': [/names no evidence/, () => done(`STATUS: done — playback proven green on the device · ${OK}`)],
  'blocked honesty': [/STATUS is blocked/, () => stopped('STATUS: blocked: waiting on the lane')],
  'failed honesty': [/STATUS is failed/, () => stopped('STATUS: failed — it broke')],
  'fixable needs-manager': [/can do yourself/, () => stopped('STATUS: needs-manager: the live checkout is detached, please restore it with git checkout main')],
  'unknown STATUS word': [/is not a STATUS word/, () => stopped('STATUS: parked — x')],
  'lease wait with a free equivalent': [/equivalent|free/i, () => done('STATUS: waiting: lease ticket t-123',
    { equivalentOf: async () => ({ ticketId: 't-123', env: 'dev', resources: ['h1'], agent: 'a', equivalents: ['h2'], refused: [], group: 'g' }) })],
  'done while a job runs': [/that is running, not done/, () => done(`STATUS: done — x · ${OK}`, { stopFacts: async () => ({ bgJobs: 1 }), stateMode: () => 'live' })],
  'verification block': [/Verification/, () => done(`STATUS: done — x · ${OK}`, { goalEntryOf: () => ({ parts: ['the thing works'] }) })],
  'tester done without a verdict': [/verdict/i, () => done(`STATUS: done — x · ${OK}`, { testerDoneOf: () => ({ ok: false, problem: 'no verdict recorded' }) })],
  'time box': [/time box/i, () => ({ listDone: async () => [], listSessions: async () => [{ name: 'a', text: 'STATUS: running: job' }], timeBoxMode: () => 'live',
    summaryMode: () => 'off', goalEntryOf: () => ({ at: '2026-01-10T09:00:00Z', timeBoxMs: 3600e3, parts: [] }) })],
  'done with open items': [/nothing open/, () => done('STATUS: done — x · closing review: docs none needed · leftovers none · unverified the phone run · bugs: none')],
  'release note and bug record': [/missing evidence/, () => done(`STATUS: done — x · ${OK}`, { integrationsOf: async () => merged })],
  'live claim before the deploy landed': [/deployed \/ live/, () => done(`It is deployed and live now.\n\nSTATUS: done — x · ${OK}`,
    { pendingLiveOf: async () => [{ id: 'int-9', deployId: 'd-1', truth: { pending: true, hosts: [{ host: 'h1', lease: 'l', holder: 'b' }] } }] })],
  'proof by risk': [/no browser proof/, () => done('STATUS: done — added the save button · closing review: docs RELEASE-NOTES.md · leftovers none · unverified none · bugs: none — a feature, nothing was broken',
    { integrationsOf: async () => mergedUi, proofMode: () => 'live' })],   // off by default since 2026-12-05: the fixture turns it on
  summary: [/Summary:/, ({ dir }) => {
    writeFileSync(join(dir, 'done-check.json'), JSON.stringify({ told: {}, summarySince: '2026-01-01T00:00:00Z' }));
    return { listSessions: async () => [{ name: 'a', text: 'answer\n\nSTATUS: done — y' }], summaryMode: () => 'live' };
  }],
  'goal check': [/Goal as given/, ({ dir, now }) => done(`STATUS: done — x · ${OK}`, { goalGate: gateIn(dir, now) })],
  reflection: [/Reflection/, ({ dir, now }) => ({ listDone: async () => [{ name: 'a', cwd: '/nowhere', verified: true, text: PROVEN }],
    goalEntryOf: () => ({ parts: ['the thing works'] }), goalGate: gateIn(dir, now) })],
  'reflection reply missing': [/no reflection reply was recorded/, async ({ dir, now }) => {
    const goalGate = gateIn(dir, now);
    const asked = await goalGate.evaluate({ name: 'a', text: PROVEN, verified: true });
    assert.equal(asked?.kind, 'reflect');
    await goalGate.sent('a', asked);
    return done(PROVEN.replace('done — x', 'done — still fine'), { goalGate, goalEntryOf: () => ({ parts: ['the thing works'] }) });
  }],
  'open suggestions': [/you cannot be done/, ({ dir, now }) => {
    const suggestions = createSuggestions({ stateDir: dir, now, log: quiet });
    suggestions.observe('a', 'Suggestions:\nWorth doing:\n1. Add a retry to the upload because it fails sometimes.\nRecommendation: 1. Should I do them?\n\nSTATUS: needs-owner: improvement suggestions above, nothing built — should I do 1?\n');
    const goalGate = gateIn(dir, now, { suggestions });
    assert.equal(goalGate.openCount('a'), 1);
    return done(`STATUS: done — x · ${OK}`, { goalGate });
  }],
};

// liveNames: without the session in it the goal gate drops its state at the end of each tick
async function ticks(t, fixture, holding) {
  const h = harness(t, null, async (at) => ({ liveNames: async () => ['a'], ...await fixture(at) }));
  const w = await h.ready;
  const counts = [];
  const tick = async (after = 0) => { h.clock.at += after; await w.tick(); counts.push(h.sent.length); };
  if (holding) h.clock.heard = h.clock.at;
  await tick();
  await tick(MESSAGE_HOLD_MS - 1000);
  await tick(1000);
  h.clock.heard = null;
  await tick(MESSAGE_HOLD_MS);
  w.stop();
  return { counts, sent: h.sent };
}

for (const [what, [says, fixture]] of Object.entries(REMINDERS)) {
  test(`hold: the ${what} reminder waits after another message, then goes once`, async (t) => {
    const free = await ticks(t, fixture, false);
    assert.deepEqual(free.counts, [1, 1, 1, 1], 'no other message: sent at once, one time');
    assert.match(free.sent[0][1], says, 'the fixture triggers the reminder it is named after');
    const held = await ticks(t, fixture, true);
    assert.deepEqual(held.counts, [0, 0, 1, 1], 'held until the hold ends, then sent, and not twice');
    assert.deepEqual(held.sent, free.sent, 'the held reminder is the same one, not lost or swapped');
  });
}

// suggestion 2 (2026-11-30): a hold is on purpose, so it is a normal log line; an error line is a real failure
async function logged(t, fixture, more) {
  const lines = { log: [], error: [] };
  const log = { log: (...a) => lines.log.push(a.join(' ')), error: (...a) => lines.error.push(a.join(' ')) };
  const h = harness(t, null, async (at) => ({ liveNames: async () => ['a'], ...await fixture(at), log, ...more }));
  const w = await h.ready;
  await w.tick(); w.stop();
  return { ...lines, sent: h.sent };
}

for (const [what, [, fixture]] of Object.entries(REMINDERS)) {
  test(`log: a held ${what} reminder is a hold, a failed send is an error (suggestion 2)`, async (t) => {
    const held = await logged(t, fixture, { draftNow: async () => true });
    assert.deepEqual([held.sent, held.error], [[], []]);
    assert.equal(held.log.length, 1, held.log.join('\n'));
    for (const line of held.log) assert.match(line, /^\[done-check\] .+ held a something is typed in the input box/);
    const failed = await logged(t, fixture, { send: async () => { throw new Error('pane gone'); } });
    assert.deepEqual([failed.log, failed.error.length], [[], 1], failed.error.join('\n'));
    assert.match(failed.error[0], /^\[done-check\] send .+ a pane gone$/);
  });
}

test('log: a time box reminder held by the cached draft flag is logged as a hold (suggestion 1)', async (t) => {
  const r = await logged(t, async (at) => {
    const f = await REMINDERS['time box'][1](at);
    return { ...f, listSessions: async () => (await f.listSessions()).map((s) => ({ ...s, draft: true })) };
  }, {});
  assert.deepEqual([r.sent, r.error, r.log], [[], [], ['[done-check] time box held a something is typed in the input box, or the pane cannot be read']]);
});

test('log: a send held for a recent message is logged as a hold (suggestion 2)', async (t) => {
  const r = await logged(t, REMINDERS['bugs field'][1], { lastMessageAt: () => Date.parse('2026-01-10T12:00:00Z') });
  assert.deepEqual([r.sent, r.error, r.log], [[], [], ['[done-check] bugs held a another message just reached the session']]);
});

test('hold: the goal check is not evaluated during the hold, so a once-only message is not used up unsent', async (t) => {
  let evaluated = 0; const delivered = [];
  // like goal-check.js reflect-missing: evaluate() claims the message, a second call has nothing left to say
  const goalGate = { evaluate: async () => (evaluated++ ? null : { kind: 'reflect-missing', message: 'answer the reflection' }), sent: async (n) => { delivered.push(n); }, forget: async () => {} };
  const h = harness(t, { goalGate, listDone: async () => [{ name: 'a', cwd: '/nowhere', text: `STATUS: done — x · ${REVIEW} · bugs: none` }] });
  h.clock.heard = h.clock.at;
  await h.w.tick();
  assert.deepEqual([evaluated, h.sent.length], [0, 0]);
  h.clock.at += MESSAGE_HOLD_MS;
  await h.w.tick();
  assert.deepEqual(h.sent, [['a', 'answer the reflection']]);
  assert.deepEqual(delivered, ['a']);
});

test('hold: the open-suggestions message waits too and is not marked sent', async (t) => {
  const delivered = [];
  const goalGate = { openSuggestions: async () => (delivered.length ? null : { kind: 'suggestions-open', message: 'open suggestions' }), openCount: () => 1,
    evaluate: async () => null, sent: async (n) => { delivered.push(n); }, forget: async () => {} };
  const h = harness(t, { goalGate, listDone: async () => [{ name: 'a', cwd: '/nowhere', text: 'STATUS: done — x' }] });
  h.clock.heard = h.clock.at;
  await h.w.tick();
  assert.deepEqual([h.sent.length, delivered.length], [0, 0]);
  h.clock.at += MESSAGE_HOLD_MS;
  await h.w.tick();
  assert.deepEqual([h.sent, delivered], [[['a', 'open suggestions']], ['a']]);
});

test('hold: a held message brings its own tick when the hold ends, not at the next 5-minute one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(t, { listDone: async () => [{ name: 'a', cwd: '/nowhere', text: 'STATUS: done — fixed' }] });
  h.clock.heard = h.clock.at;
  await h.w.tick();
  assert.equal(h.sent.length, 0);
  h.clock.at += MESSAGE_HOLD_MS;
  t.mock.timers.tick(MESSAGE_HOLD_MS - 1);
  assert.equal(h.sent.length, 0);
  t.mock.timers.tick(1);
  // the tick does real file work: wait on the clock, not a count of loop turns (200 turns passed in 3 ms on the lane, 2026-12-01)
  for (const end = performance.now() + 5000; !h.sent.length && performance.now() < end;) await new Promise((r) => setImmediate(r));
  assert.equal(h.sent.length, 1);
  h.w.stop();
});

test('hold: a pending hold retry never pushes a sooner early check back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const h = harness(t, { listDone: async () => { reads++; return [{ name: 'a', cwd: '/nowhere', text: 'STATUS: done — fixed' }]; } });
  h.clock.heard = h.clock.at;
  await h.w.tick();   // held: a retry is pending MESSAGE_HOLD_MS from now
  h.clock.at += 61_000;   // past the gap between early checks
  h.w.soon(1000);
  t.mock.timers.tick(1000);
  assert.equal(reads, 2);
  h.w.stop();
});

test('a hold for a busy host is kept per session, journalled when it starts, and said in the unaccepted alert', async (t) => {
  const dir = makeTmp('dc-busy-');
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  let at = 1_800_000_000_000, load = 4;
  const sent = [], evaluated = [];
  const w = createDoneCheck({ stateDir: dir, git: async () => { throw new Error('no git'); }, mode: () => 'live', log: { log() {}, error() {} }, now: () => at,
    listDone: async () => [{ name: 'tester-0000000001', text: 'STATUS: done — built it' }], listSessions: async () => [], pressure: () => ({ loadPerCore: load, ramAvailPct: 60 }),
    goalGate: { evaluate: async (s) => { evaluated.push(s.name); return null; }, forget: async () => {}, sent: async () => {} }, send: async (n, text) => { sent.push([n, text]); } });
  const since = at;
  assert.equal(await w.loadHeldOf('tester-0000000001', since), null);
  await w.tick(); at += 5 * 60e3; await w.tick();
  assert.deepEqual(sent, []);
  assert.deepEqual(evaluated, []);
  const held = await w.loadHeldOf('tester-0000000001', since);
  assert.deepEqual(held, { n: 2, first: since, last: since + 5 * 60e3 });
  const rows = readFileSync(join(dir, 'done-check.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.held);
  assert.deepEqual(rows.map((r) => [r.session, r.held, r.loadPerCore]), [['tester-0000000001', 'host busy', 4]]);
  // only what happened since the asked time counts, and a quiet host adds nothing
  assert.equal((await w.loadHeldOf('tester-0000000001', since + 1)).n, 1);
  load = 0.2; at += 5 * 60e3; await w.tick();
  assert.equal((await w.loadHeldOf('tester-0000000001', since)).n, 2);

  const x = { task: 'T-261130-ad7f0d', tester: 'tester-0000000001', since: new Date(since).toISOString() };
  const busy = unacceptedBody(x, { n: 500, first: since, last: at }), plain = unacceptedBody(x, null);
  assert.match(busy, /busy host delayed the done check: held 500 time\(s\), \d\d:\d\d-\d\d:\d\d UTC \(done-check\.jsonl\)/);
  assert.match(busy, /accept_final\.$/);
  assert.doesNotMatch(plain, /busy/);
  for (const body of [busy, plain]) assert.ok(body.length <= 300, `${body.length}: the event cuts a body at 300`);
});
