// Session cap (manager 2026-11-28): the held decision, the config and the working count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capState, sessionCapConfig, countWorking, createStartSlots, waitForRoom, cbsessionStartTimeoutMs, DEFAULT_SESSION_CAP } from '../session-cap.js';

test('defaults: 4 working sessions, load5 6 absolute; manager.json and env; "off" turns it off; bad values fall back', () => {
  assert.deepEqual(sessionCapConfig(undefined), { max: 4, load: 6 });
  assert.deepEqual({ ...DEFAULT_SESSION_CAP }, { max: 4, load: 6 });
  assert.deepEqual(sessionCapConfig({ max: 5, load: 9 }), { max: 5, load: 9 });
  assert.deepEqual(sessionCapConfig({ max: 0, load: 'x', loadPerCore: 3 }), { max: 4, load: 6 });
  assert.deepEqual(sessionCapConfig({ max: 5 }, { GHOSTY_SESSION_CAP_MAX: '2', GHOSTY_SESSION_CAP_LOAD: '12' }), { max: 2, load: 12 });
  assert.equal(sessionCapConfig({}, { GHOSTY_SESSION_CAP: 'off' }), null);
  assert.equal(sessionCapConfig('off'), null); assert.equal(sessionCapConfig({ mode: 'off' }), null);
});

test('held at 4 working sessions or load5 >= 6, each with its reason; off is never held', () => {
  const cfg = sessionCapConfig();
  assert.equal(capState({ working: 3, load5: 5.9, cfg }).held, false);
  assert.deepEqual(capState({ working: 4, load5: 1, cfg }).reasons, ['4 sessions working (cap 4)']);
  assert.deepEqual(capState({ working: 0, load5: 6, cfg }).reasons, ['load 6.0 (cap 6)']);
  assert.equal(capState({ working: 30, load5: 50, cfg: null }).held, false);
});

test('a let-through start holds its slot until it shows as working or the claim runs out', () => {
  let t = 0;
  const slots = createStartSlots({ ttlMs: 10, now: () => t });
  slots.claim('a'); slots.claim('b');
  assert.equal(slots.pending([]), 2);
  assert.equal(slots.pending(['a']), 1);
  t = 11; assert.equal(slots.pending([]), 0);
});

test('waitForRoom waits as long as it takes; a caller that leaves starts nothing', async () => {
  let n = 0;
  assert.equal(await waitForRoom({ check: () => ({ held: ++n < 500 }), sleep: async () => {} }), true);
  assert.equal(n, 500);
  assert.equal(await waitForRoom({ check: () => ({ held: true }), aborted: () => ++n > 505, sleep: async () => {} }), false);
});

test('only local working sessions count: not the manager, not a Mac or cloud row', () => {
  const status = { a: { state: 'working' }, b: { state: 'idle' }, c: { state: 'idle' }, mgr: { state: 'working' }, 'mac:x': { state: 'working' } };
  assert.equal(countWorking(status, { managers: ['mgr'], working: (n) => n === 'c' }), 2);
  assert.equal(countWorking(null), 0);
});

test('cbsessionStartTimeoutMs: the exec outlives a long cap wait', () => {
  assert.equal(cbsessionStartTimeoutMs({}), 180_000 + 86_400_000);
  assert.equal(cbsessionStartTimeoutMs({ CBSESSION_CAP: 'off' }), 180_000);
});
