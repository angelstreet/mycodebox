// The scaled clock of the routing tests (owner 2026-12-03, the lane-speed round's suggestion 1). The helper itself is what the tests
// share; this file checks that it scales what it says it scales, and that the windows it hands the server keep the relations the
// routing tests rely on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SCALE, SCALE, scaleOf, ms, pollMs, budget, serverEnv, serverConfig, QUIET_MS, DIGEST_LEAVE_MS, STARTER_TIMEOUT_MS, STARTER_TIMEOUT_MIN, DIGEST_MINUTES, WORKING_HOLD_MS, STALL_SETTLE_MS, TICK_MS } from '../scripts/test-clock.js';

test('the clock: the scale is a tenth by default, and a full clock on request', () => {
  assert.equal(DEFAULT_SCALE, 0.1);
  assert.equal(scaleOf({}), 0.1);
  assert.equal(scaleOf({ TEST_TIME_SCALE: '1' }), 1);
  assert.equal(scaleOf({ TEST_TIME_SCALE: '0.5' }), 0.5);
  assert.equal(scaleOf({ TEST_TIME_SCALE: '0' }), 0.1, 'zero is not a clock');
  assert.equal(scaleOf({ TEST_TIME_SCALE: 'x' }), 0.1, 'nonsense is not a clock');
  assert.equal(scaleOf({ TEST_TIME_SCALE: '2' }), 0.1, 'a scale above the real clock is not asked for');
  assert.equal(SCALE, scaleOf(process.env), 'the run uses the scale of its environment');
});

test('the clock: a wait is scaled and never zero', () => {
  assert.equal(ms(1000), Math.round(1000 * SCALE));
  assert.ok(ms(1) >= 1, 'a wait of 0 is a busy loop');
  assert.ok(pollMs(500) >= 50, 'a poll under 50 ms is a busy loop');
  assert.equal(pollMs(500), Math.max(50, Math.round(500 * SCALE)));
});

test('the clock: a wait loop polls until the budget is spent', () => {
  const b = budget(4000, 50);
  assert.equal(b.tries, 80);
  assert.equal(b.pollMs, 50);
  assert.ok(budget(1, 50).tries >= 1, 'a budget of zero still tries once');
});

test('the clock: the quiet window outlasts the digest, the only late notice', () => {
  assert.ok(QUIET_MS > DIGEST_LEAVE_MS, `the quiet window (${QUIET_MS} ms) must outlast the digest (${DIGEST_LEAVE_MS} ms)`);
  assert.ok(DIGEST_LEAVE_MS > 0);
  assert.ok(DIGEST_MINUTES > 0, 'the digest leaves');
});

test('the clock: the starter time out is long enough to tell the two fall backs apart', () => {
  assert.ok(STARTER_TIMEOUT_MS >= 6000, 'the time out is at least 6 s: the "at once" path is one tick');
  assert.equal(STARTER_TIMEOUT_MIN, STARTER_TIMEOUT_MS / 60000, 'the manager config takes minutes');
  assert.ok(STARTER_TIMEOUT_MS * 0.6 > 2000, 'the "at once" budget leaves room for a loaded host');
});

test('the clock: the server runs on the scaled windows', () => {
  const env = serverEnv();
  assert.equal(env.WORKING_HOLD_MS, String(WORKING_HOLD_MS));
  assert.equal(env.STALL_SETTLE_MS, String(STALL_SETTLE_MS));
  assert.equal(env.TICK_MS, String(TICK_MS));
  assert.ok(Number(env.TICK_MS) >= 100, 'the server still looks at the panes a few times a second');
  const cfg = serverConfig();
  assert.equal(cfg.starterTimeoutMin, STARTER_TIMEOUT_MIN);
  assert.equal(cfg.pushDigestMinutes, DIGEST_MINUTES);
});
