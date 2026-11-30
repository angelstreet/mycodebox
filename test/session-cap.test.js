// Session cap (manager 2026-11-28): the held decision, the config and the working count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capState, sessionCapConfig, countWorking, DEFAULT_SESSION_CAP } from '../session-cap.js';

test('defaults from the load data: 8 working sessions, 3 load per core; "off" turns it off; bad values fall back', () => {
  assert.deepEqual(sessionCapConfig(undefined), { ...DEFAULT_SESSION_CAP });
  assert.deepEqual(sessionCapConfig({ max: 5, loadPerCore: 2.5 }), { max: 5, loadPerCore: 2.5 });
  assert.deepEqual(sessionCapConfig({ max: 0, loadPerCore: 'x' }), { max: 8, loadPerCore: 3 });
  assert.equal(sessionCapConfig('off'), null); assert.equal(sessionCapConfig({ mode: 'off' }), null);
});

test('held at the session count or at the load, each with its reason; off is never held', () => {
  const cfg = sessionCapConfig();
  assert.equal(capState({ working: 7, load5: 10, cores: 6, cfg }).held, false);
  const full = capState({ working: 8, load5: 4, cores: 6, cfg });
  assert.equal(full.held, true); assert.deepEqual(full.reasons, ['8 sessions working (cap 8)']);
  const hot = capState({ working: 2, load5: 18.04, cores: 6, cfg });
  assert.equal(hot.held, true); assert.match(hot.reasons[0], /^load 18\.0 on 6 cores/);
  const off = capState({ working: 30, load5: 50, cores: 6, cfg: null });
  assert.equal(off.held, false); assert.equal(off.off, true);
});

test('only local working sessions count: not the manager, not a Mac or cloud row', () => {
  const status = { a: { state: 'working' }, b: { state: 'idle' }, c: { state: 'idle' }, mgr: { state: 'working' }, 'mac:x': { state: 'working' } };
  assert.equal(countWorking(status, { managers: ['mgr'], working: (n) => n === 'c' }), 2);
  assert.equal(countWorking(null), 0);
});

test('cbsessionStartTimeoutMs: the exec outlives cbsession\'s cap wait', async () => {
  const { cbsessionStartTimeoutMs } = await import('../session-cap.js');
  assert.equal(cbsessionStartTimeoutMs({}), 180_000 + 3_600_000);
  assert.equal(cbsessionStartTimeoutMs({ CBSESSION_CAP_WAIT: '600' }), 780_000);
  assert.equal(cbsessionStartTimeoutMs({ CBSESSION_CAP: 'off' }), 180_000);
  assert.equal(cbsessionStartTimeoutMs({ CBSESSION_CAP_WAIT: 'x' }), 3_780_000);
});
