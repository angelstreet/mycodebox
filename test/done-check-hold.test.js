// suggestion 1 (2026-11-30): every done-check message waits MESSAGE_HOLD_MS after another message reached the session, not only the summary reminder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDoneCheck, MESSAGE_HOLD_MS } from '../done-check.js';

const REVIEW = 'closing review: docs none needed · leftovers none · unverified none';
function harness(t, extra) {
  const dir = mkdtempSync(join(tmpdir(), 'done-check-hold-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sent = [], clock = { at: Date.parse('2026-01-10T12:00:00Z'), heard: null };
  const w = createDoneCheck({ stateDir: dir, git: async () => { throw new Error('no git'); }, listDone: async () => [], listSessions: async () => [], now: () => clock.at,
    lastMessageAt: () => clock.heard, mode: () => 'live', log: { error() {} }, pressure: () => ({ loadPerCore: 0.2, ramAvailPct: 60 }), send: async (n, text) => { sent.push([n, text]); }, ...extra });
  return { w, sent, clock };
}

for (const [what, line] of [
  ['closing review', 'STATUS: done — fixed'],
  ['bugs field', `STATUS: done — fixed · ${REVIEW}`],
  ['leftovers', 'STATUS: done — fixed, leftovers: the second page · bugs: none'],
]) {
  test(`hold: the ${what} reminder waits after another message, then goes once`, async (t) => {
    const h = harness(t, { listDone: async () => [{ name: 'a', cwd: '/nowhere', text: line }] });
    h.clock.heard = h.clock.at - 1000;
    await h.w.tick();
    assert.equal(h.sent.length, 0, 'one second after another message: held');
    h.clock.at += MESSAGE_HOLD_MS - 2000;
    await h.w.tick();
    assert.equal(h.sent.length, 0, 'still inside the hold');
    h.clock.at += 1000;
    await h.w.tick();
    assert.equal(h.sent.length, 1, 'held, not recorded as told: sent when the hold ends');
    h.clock.at += MESSAGE_HOLD_MS;
    await h.w.tick();
    assert.equal(h.sent.length, 1, 'and not twice');
  });
}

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
  for (let i = 0; i < 200 && !h.sent.length; i++) await new Promise((r) => setImmediate(r));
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
