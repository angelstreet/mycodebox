// Time box after an accepted done (2026-11-26): a session whose done was accepted was woken 49 s after it answered a notice with
// `STATUS: acknowledged`, because the box only looked at the latest STATUS word. An accepted done closes the box of that task.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { hashToken } from '../lease-routes.js';
import { createDoneCheck } from '../done-check.js';
import { laneWaitOf, LANE_WAIT_CAP_MS } from '../status-honesty.js';
import { createRemoteStops, PREFIX } from '../remote-stops.js';
import { createIntegrationLane } from '../integration-lane.js';

const HOUR = 3600e3;
const PARTS = ['a works', 'b is deployed'];
const doneText = (second = 'pass') => `Verification:\n1. pass — int-1a1cc905977d8c7a9\n2. ${second} — int-1a1cc905977d8c7a9\nSTATUS: done — shipped · goal: achieved · evidence: int-1a1cc905977d8c7a9 · closing review: docs none needed · leftovers none · unverified none · bugs: none`;
const ACK = 'STATUS: acknowledged';

function harness({ gate = null, parts = PARTS, stateDir = tmp('ghosty-tb-') } = {}) {
  const s = { text: 'STATUS: running: pid 1 — the suite', sent: [], events: [], t: Date.now() };
  s.entry = { goal: 'ship it', parts, timeBoxMs: HOUR, at: new Date(s.t - HOUR / 2).toISOString() };
  const row = () => ({ name: 'k', cwd: '/nowhere', working: false, text: s.text });
  const make = () => createDoneCheck({
    stateDir, git: async () => { throw new Error('no repo'); }, log: { error() {} }, now: () => s.t, mode: () => 'live', timeBoxMode: () => 'live',
    pressure: () => ({ loadPerCore: 0.1, ramAvailPct: 80 }), draftNow: async () => false,
    listDone: async () => (/^STATUS: done/m.test(s.text) ? [row()] : []), listSessions: async () => [row()], liveNames: async () => ['k'],
    goalEntryOf: () => s.entry, laneQueueOf: () => s.queue || [], goalGate: gate || { forget: async () => {}, evaluate: async () => null, sent: async () => {} },
    send: async (n, x) => { s.sent.push(x); }, record: async (e) => { s.events.push(e.key); },
  });
  let w = make();
  s.restart = () => { w = make(); };
  s.say = async (text, afterMs = 0) => { s.t += afterMs; s.text = text; await w.tick(); };
  s.wakes = () => s.sent.filter((x) => /Time box reached/.test(x)).length;
  s.items = () => s.events.filter((k) => k === 'time-box:k').length;
  return s;
}

test('an accepted done, then "STATUS: acknowledged" past the box: no wake, no manager item, also after a restart', async () => {
  const s = harness();
  await s.say(doneText());                 // inside the box
  await s.say(ACK, HOUR);                  // past it
  await s.say(ACK, HOUR);
  s.restart(); await s.say(ACK, HOUR);
  await s.say('STATUS: needs-manager: improvement suggestions above, nothing built — should I do 1?', HOUR);
  assert.equal(s.wakes(), 0);
  assert.equal(s.items(), 0);
});

test('accepted after the wake had gone out: no manager item once the later reply replaces the done line', async () => {
  const s = harness();
  await s.say('STATUS: running: pid 1', HOUR);
  assert.equal(s.wakes(), 1);
  await s.say(doneText(), 60e3);
  await s.say(ACK, HOUR);
  assert.equal(s.wakes(), 1);
  assert.equal(s.items(), 0);
});

test('a done the goal gate accepts (no stored Done-when rows) closes the box too', async () => {
  const s = harness({ parts: [], gate: { forget: async () => {}, evaluate: async () => ({ kind: 'accepted' }), sent: async () => {} } });
  await s.say(doneText());
  await s.say(ACK, HOUR);
  assert.equal(s.wakes(), 0);
});

test('controls: a done that was not accepted, no done at all, and a new task under the same name are still woken', async () => {
  const failedRow = harness();
  await failedRow.say(doneText('fail'));
  await failedRow.say(ACK, HOUR);
  assert.equal(failedRow.wakes(), 1, 'a done with a failing row closes nothing');

  const leftovers = harness();
  await leftovers.say(doneText().replace('leftovers none', 'leftovers bug-0a1b2c3d'));
  await leftovers.say(ACK, HOUR);
  assert.equal(leftovers.wakes(), 1, 'a done with leftovers closes nothing');

  const never = harness();
  await never.say(ACK, HOUR);
  assert.equal(never.wakes(), 1);

  const next = harness();
  await next.say(doneText());
  next.entry = { ...next.entry, at: new Date(next.t).toISOString() };
  await next.say('STATUS: running: pid 2', 2 * HOUR);
  assert.equal(next.wakes(), 1, 'the new task has its own box');
});

test('time queued in the lane is not on the clock: no wake until the box is spent without it', async () => {
  const s = harness();                                         // the goal is half a box old
  const from = s.t;
  s.queue = [[from, null]];                                    // still queued
  await s.say('STATUS: waiting: integration int-0a1b', HOUR * 0.9);
  assert.equal(s.wakes(), 0);
  s.queue = [[from, s.t]];                                     // started: 0.9 h excluded, 0.5 h on the clock
  await s.say('STATUS: running: pid 1', HOUR * 0.4);
  assert.equal(s.wakes(), 0);
  await s.say('STATUS: running: pid 1', HOUR * 0.2);           // 1.1 h on the clock
  assert.equal(s.wakes(), 1);
});

test('the excluded wait is capped: a request queued for ever still ends the box', async () => {
  const s = harness();
  s.queue = [[s.t, null]];
  await s.say('STATUS: running: pid 1', HOUR * 1.4);           // 1.9 h old, at most 1 h (the box) excluded
  assert.equal(s.wakes(), 0);
  await s.say('STATUS: running: pid 1', HOUR * 0.2);
  assert.equal(s.wakes(), 1);
});

test('laneWaitOf: only after the goal start, overlaps once, never over the box or 2 h', () => {
  assert.equal(laneWaitOf([], 0, HOUR, HOUR), 0);
  assert.equal(laneWaitOf([[-HOUR, 10]], 0, HOUR, HOUR), 10, 'the part before the goal does not count');
  assert.equal(laneWaitOf([[-HOUR, -10]], 0, HOUR, HOUR), 0);
  assert.equal(laneWaitOf([[50, 80], [10, 60], [20, 30], [90, null]], 0, 100, HOUR), 80);
  assert.equal(laneWaitOf([[0, null]], 0, 9 * HOUR, HOUR / 2), HOUR / 2);
  assert.equal(laneWaitOf([[0, null]], 0, 9 * HOUR, 6 * HOUR), LANE_WAIT_CAP_MS);
});

test('lane.queueSpans: queued -> start, still queued, cancelled in the queue; the --for session is the one waiting', (t) => {
  const stateDir = tmp('ghosty-tb-lane-'), at = (m) => new Date(Date.UTC(2026, 0, 1, 10, m)).toISOString(), ms = (m) => Date.parse(at(m));
  mkdirSync(join(stateDir, 'integration'), { recursive: true });
  const rec = (n, o) => JSON.stringify({ id: `int-${n}`, seq: n, repo: 'r', branch: `b${n}`, target: 'main', session: 'k', forSession: null, state: 'merged', createdAt: at(n), updatedAt: at(n), startedAt: null, endedAt: null, steps: [], ...o });
  writeFileSync(join(stateDir, 'integration', 'requests.jsonl'), [rec(1, { startedAt: at(40), endedAt: at(45) }), rec(2, { state: 'cancelled', endedAt: at(9) }),
    rec(3, { state: 'queued', settleUntil: '2999-01-01T00:00:00.000Z' }), rec(4, { session: 'manager', forSession: 'k', startedAt: at(6), endedAt: at(7) }), rec(5, { session: 'other', startedAt: at(50) })].join('\n') + '\n');
  const lane = createIntegrationLane({ stateDir, config: { repos: {} }, notify: () => {} });
  lane.start(); t.after(() => lane.stop());
  assert.deepEqual(lane.queueSpans('k').sort((a, b) => a[0] - b[0]), [[ms(1), ms(40)], [ms(2), ms(9)], [ms(3), null], [ms(4), ms(6)]]);
});

test('Mac stop hook: a session whose merge sat queued is not told yet', async (t) => {
  const dir = tmp('ghosty-tb-macq-'), token = 'tok-tbox-0123456789abcdef';   // leak-scan: allow (fake test token)
  writeFileSync(join(dir, 'clients.json'), JSON.stringify({ clients: [{ name: 'mac-a', sha256: hashToken(token), remote: true }] }));
  const clock = Date.now(), entry = { goal: 'ship it', parts: PARTS, timeBoxMs: HOUR, at: new Date(clock - 1.5 * HOUR).toISOString() };
  const manager = { sessionOn: () => true, observe() {}, pendingIdOf: () => null, forget() {}, setRemoteHooks() {}, cancelAuto() {}, stallOf: () => null, triageOf: () => null, autoOf: () => null };
  let queue = [[clock - HOUR, null]];
  const remote = createRemoteStops({ manager, dir, stateDir: dir, goals: { get: () => entry, capture() {} }, timeBoxMode: () => 'live', laneQueueOf: () => queue, now: () => clock, graceMs: 100, pollWaitMs: 100 });
  const server = http.createServer((req, res) => { remote.handle(req, res); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}${PREFIX}`, headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const stop = async (n) => {
    const posted = await (await fetch(`${base}/stops`, { method: 'POST', headers, body: JSON.stringify({ machine: 'mac-test', project: 'demo', session_id: `sid-q${n}-aaaaaaaa`, session_name: `q${n}`, text: ACK }) })).json();
    return String((await (await fetch(`${base}/stops/${posted.id}/answer?wait=1`, { headers })).json()).answer || '');
  };
  assert.doesNotMatch(await stop(1), /Time box reached/, '90 min old, 60 of them queued');
  queue = [];
  assert.match(await stop(2), /Time box reached/, 'control: nothing queued');
});

test('Mac stop hook: no time-box answer after an accepted done; an open Mac session still gets one', async (t) => {
  const dir = tmp('ghosty-tb-mac-'), token = 'tok-tbox-0123456789abcdef';   // leak-scan: allow (fake test token)
  writeFileSync(join(dir, 'clients.json'), JSON.stringify({ clients: [{ name: 'mac-a', sha256: hashToken(token), remote: true }] }));
  let clock = Date.now();
  const entry = { goal: 'ship it', parts: PARTS, timeBoxMs: HOUR, at: new Date(clock - HOUR / 2).toISOString() };
  const manager = { sessionOn: () => true, observe() {}, pendingIdOf: () => null, forget() {}, setRemoteHooks() {}, cancelAuto() {}, stallOf: () => null, triageOf: () => null, autoOf: () => null };
  const make = () => createRemoteStops({ manager, dir, stateDir: dir, goals: { get: () => entry, capture() {} }, timeBoxMode: () => 'live', now: () => clock, graceMs: 100, pollWaitMs: 100 });
  let remote = make();
  const server = http.createServer((req, res) => { remote.handle(req, res); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}${PREFIX}`, headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const stop = async (n, text) => {
    const posted = await (await fetch(`${base}/stops`, { method: 'POST', headers, body: JSON.stringify({ machine: 'mac-test', project: 'demo', session_id: `sid-${n}-aaaaaaaa`, session_name: `m${n}`, text }) })).json();
    return String((await (await fetch(`${base}/stops/${posted.id}/answer?wait=1`, { headers })).json()).answer || '');
  };
  assert.doesNotMatch(await stop(1, doneText()), /Time box reached/);
  clock += HOUR;
  assert.doesNotMatch(await stop(1, ACK), /Time box reached/);
  assert.match(await stop(2, ACK), /Time box reached/, 'control: no accepted done');
  remote = make();   // a server restart: the Mac session rows are new, the closed box is not
  assert.doesNotMatch(await stop(1, ACK), /Time box reached/);
});
