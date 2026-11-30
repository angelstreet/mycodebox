// Tester close (owner 2026-11-30, tester-worker.js onClose): a tester whose verdict is recorded is closed through the normal guarded
// close path once CLOSE_AFTER_MS old; a refused close is handed back to the tester once and, still refused HANDBACK_MS later, raises
// one manager event. No finished tester stays open silently.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTesterWorker, testerName, testerBrief, CLOSE_AFTER_MS, HANDBACK_MS } from '../tester-worker.js';
import { createTasks } from '../tasks.js';
import { tmp } from './helpers-tmp.js';

const TASK = 'T-261130-abc123';
const req = (x = {}) => ({ id: 'int-1a2290000000abcde', repo: 'mycodebox', branch: 'feat/x', state: 'deployed', deployScope: 'server', task: TASK, session: 'dev-1', mergeSha: 'a'.repeat(40), ...x });
const refused = (msg) => Object.assign(new Error(msg), { status: 409 });

function world({ close } = {}) {
  const stateDir = tmp('tester-close-');
  const tasks = createTasks({ stateDir });
  let t = Date.parse('2026-11-30T12:00:00Z');
  const closes = [], sent = [], events = [], open = new Set();
  const w = createTesterWorker({ stateDir, mode: () => 'live', dirOf: () => '/tmp/checkout', now: () => t,
    goalOf: async () => ({ goal: 'G', parts: ['the page shows X'] }),
    startSession: async (o) => { open.add(o.name); },
    closeSession: async (name) => { closes.push(name); if (close) await close(name); open.delete(name); return { ok: true, name }; },
    sessionGone: async (name) => !open.has(name),
    onCloseRefused: async (x) => { events.push(x); },
    sendToSession: async (n, text) => { sent.push([n, text]); },
    reopen: (task, o) => tasks.reopen(task, o), record: (task, kind, data) => tasks.record(task, kind, data), log: { error: () => {} } });
  return { w, closes, sent, events, open, tick: (ms) => { t += ms; }, name: testerName(req()) };
}

test('a recorded verdict closes its tester through closeSession once CLOSE_AFTER_MS old, once', async () => {
  const x = world();
  await x.w.onLane(req(), { final: true, state: 'deployed' });
  assert.ok(x.open.has(x.name));
  assert.deepEqual(await x.w.onClose(), []);                       // no verdict yet: never closed
  assert.equal((await x.w.verdict({ request: req().id, verdict: 'pass', by: x.name, proof: '1. screenshot /tmp/x.png' })).status, 200);
  await x.w.onClose();
  assert.deepEqual(x.closes, []);                                   // inside the grace: its done line and a note still fit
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

test('a reopen or found-bug verdict closes the tester too; a tester already gone is recorded gone, not closed', async () => {
  const x = world();
  await x.w.onLane(req(), { final: true, state: 'deployed' });
  await x.w.verdict({ request: req().id, verdict: 'reopen', line: '1', by: x.name, proof: 'the page shows Y, screenshot /tmp/y.png' });
  x.tick(CLOSE_AFTER_MS);
  await x.w.onClose();
  assert.deepEqual(x.closes, [x.name]);
  const y = world();
  await y.w.onLane(req(), { final: true, state: 'deployed' });
  await y.w.verdict({ request: req().id, verdict: 'pass', by: y.name, proof: '1. screenshot /tmp/ok.png shows X' });
  y.open.delete(y.name);
  y.tick(CLOSE_AFTER_MS);
  assert.equal((await y.w.onClose())[0].how, 'gone');
  assert.deepEqual(y.closes, []);
});

test('a refused close (409, unsaved work) is handed back once, then closed when the tester cleaned up', async () => {
  let dirty = true;
  const x = world({ close: async () => { if (dirty) throw refused('refused: it has uncommitted or unmerged work'); } });
  await x.w.onLane(req(), { final: true, state: 'deployed' });
  assert.equal((await x.w.verdict({ request: req().id, verdict: 'pass', by: x.name, proof: '1. screenshot /tmp/ok.png shows X' })).body.error, undefined);
  x.tick(CLOSE_AFTER_MS);
  const out = await x.w.onClose();
  assert.equal(out[0].kind, 'close-refused');
  const hand = x.sent.filter(([n]) => n === x.name);
  assert.equal(hand.length, 1);
  assert.match(hand[0][1], /uncommitted or unmerged work/);
  assert.match(hand[0][1], /commit it .* else discard it/);
  x.tick(60e3);
  await x.w.onClose();
  assert.equal(x.sent.filter(([n]) => n === x.name).length, 1);     // one hand-back, not one per tick
  dirty = false;                                                    // the tester committed or discarded its edit
  x.tick(60e3);
  assert.equal((await x.w.onClose())[0].kind, 'closed');
  assert.ok(!x.open.has(x.name));
  assert.deepEqual(x.events, []);
});

test('still refused HANDBACK_MS after the hand-back: exactly one manager event, never a silent leftover', async () => {
  const x = world({ close: async () => { throw refused('refused: it holds lease vpt-pi1/device1'); } });
  await x.w.onLane(req(), { final: true, state: 'deployed' });
  assert.equal((await x.w.verdict({ request: req().id, verdict: 'pass', by: x.name, proof: '1. screenshot /tmp/ok.png shows X' })).body.error, undefined);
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

test('only sessions that posted a verdict as testers are closed; a non-409 error retries on the next tick', async () => {
  let fail = true;
  const x = world({ close: async () => { if (fail) throw new Error('tmux: server busy'); } });
  await x.w.onLane(req(), { final: true, state: 'deployed' });
  assert.equal((await x.w.verdict({ request: req().id, verdict: 'pass', by: x.name, proof: '1. screenshot /tmp/ok.png shows X' })).body.error, undefined);
  x.tick(CLOSE_AFTER_MS);
  assert.deepEqual(await x.w.onClose(), []);
  assert.equal(x.sent.length, 0);                                   // not a refusal: no hand-back
  fail = false;
  assert.equal((await x.w.onClose())[0].kind, 'closed');
});

test('the brief tells the tester it is closed after its verdict', () => {
  assert.match(testerBrief(req(), { goal: 'G', parts: ['one'] }), /harness closes this session 5 minutes after your verdict/);
});
