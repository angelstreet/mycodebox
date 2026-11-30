// Tester close (owner 2026-11-30, tester-worker.js onClose): a tester whose verdict is recorded is closed through the normal guarded
// close path once its done has settled (round-done: done accepted, no suggestion open; or SETTLE_MAX_MS after the verdict); a later round
// at work (a goal taken after the verdict) or an open suggestion keeps it open. A refused close is handed back to the tester once and,
// still refused HANDBACK_MS later, raises one manager event. No finished tester stays open silently.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTesterWorker, testerName, testerBrief, CLOSE_AFTER_MS, HANDBACK_MS, SETTLE_MAX_MS } from '../tester-worker.js';
import { createTasks } from '../tasks.js';
import { tmp } from './helpers-tmp.js';

const TASK = 'T-261130-abc123';
const PROOF = '1. screenshot /tmp/ok.png shows X';
const req = (x = {}) => ({ id: 'int-1a2290000000abcde', repo: 'mycodebox', branch: 'feat/x', state: 'deployed', deployScope: 'server', task: TASK, session: 'dev-1', mergeSha: 'a'.repeat(40), ...x });
const refused = (msg) => Object.assign(new Error(msg), { status: 409 });

async function world({ close, verdict = 'pass' } = {}) {
  const stateDir = tmp('tester-close-');
  const tasks = createTasks({ stateDir });
  let t = Date.parse('2026-11-30T12:00:00Z');
  const closes = [], sent = [], events = [], open = new Set(), goalAt = {}, openSugg = {};
  const w = createTesterWorker({ stateDir, mode: () => 'live', dirOf: () => '/tmp/checkout', now: () => t,
    goalOf: async () => ({ goal: 'G', parts: ['the page shows X'] }),
    startSession: async (o) => { open.add(o.name); goalAt[o.name] = new Date(t).toISOString(); },
    closeSession: async (name) => { closes.push(name); if (close) await close(name); open.delete(name); return { ok: true, name }; },
    sessionGone: async (name) => !open.has(name),
    goalAtOf: (name) => goalAt[name] || null, openSuggestionsOf: (name) => openSugg[name] || 0,
    onCloseRefused: async (x) => { events.push(x); },
    sendToSession: async (n, text) => { sent.push([n, text]); },
    reopen: (task, o) => tasks.reopen(task, o), record: (task, kind, data) => tasks.record(task, kind, data), log: { error: () => {} } });
  const name = testerName(req());
  await w.onLane(req(), { final: true, state: 'deployed' });
  const tick = (ms) => { t += ms; };
  tick(60e3);
  const body = { request: req().id, verdict, by: name, proof: PROOF, ...(verdict === 'reopen' ? { line: '1' } : {}) };
  const r = await w.verdict(body);
  assert.equal(r.status, 200, r.body.error);
  tick(1000);                                                       // the done line comes after the verdict
  return { w, closes, sent, events, open, goalAt, openSugg, tick, name, iso: () => new Date(t).toISOString() };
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
