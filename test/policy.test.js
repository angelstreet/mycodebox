import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluatePolicy as ev, suggestAgent, shortPercent, weeklyProjection } from '../public/policy.js';

const NOW = Date.parse('2026-10-03T12:00:00Z');
const DAY = 86400;
const nowS = NOW / 1000;
const win = (name, usedPercent, extra = {}) => ({ name, usedPercent, resetsAt: nowS + 3600, ...extra });
const plan = (p, label, windows, extra = {}) => ({ plan: p, label, windows, stale: false, ...extra });
// week window `elapsed` of the way through with `used` % used
const week = (used, elapsed) => win('week', used, { resetsAt: nowS + (1 - elapsed) * 7 * DAY });
const q = (...plans) => ({ at: NOW, plans });
const claude = (h, wk = week(10, 0.5)) => plan('claude', 'Claude Max', [win('5h', h), wk]);
const run = (priority, quota, agent = 'claude', config, billing) => ev({ priority, agent, quota, now: NOW, config, billing });

test('P0 is always allowed, even at 99 %', () => {
  assert.equal(run('P0', q(claude(99))).action, 'allow');
  assert.equal(run('P0', q(claude(99, week(99, 0.2)))).action, 'allow');
});

test('P1: allowed under the threshold, held at and above it', () => {
  assert.equal(run('P1', q(claude(79.9))).action, 'allow');
  const h = run('P1', q(claude(80)));
  assert.equal(h.action, 'hold');
  assert.match(h.reason, /Claude Max 5h 80%/);
  assert.equal(run('P1', q(claude(95))).action, 'hold');
  assert.equal(run('P1', q(claude(60)), 'claude', { p1MaxPct: 50 }).action, 'hold');
});

test('P1 ignores the weekly projection', () => {
  assert.equal(run('P1', q(claude(10, week(90, 0.2)))).action, 'allow');
});

test('P2: held on the 5h window at 80 %, allowed under', () => {
  assert.equal(run('P2', q(claude(79))).action, 'allow');
  const h = run('P2', q(claude(86)));
  assert.equal(h.action, 'hold');
  assert.match(h.reason, /5h 86%/);
  assert.equal(run('P2', q(claude(70)), 'claude', { p2MaxPct: 60 }).action, 'hold');
});

test('P2: weekly window projected to run out before reset is held', () => {
  // 30 % used at 25 % elapsed -> 120 % projected
  const h = run('P2', q(claude(10, week(30, 0.25))));
  assert.equal(h.action, 'hold');
  assert.match(h.reason, /week 30%/);
  // 40 % used at 50 % elapsed -> 80 %: fine
  assert.equal(run('P2', q(claude(10, week(40, 0.5)))).action, 'allow');
  // exactly 100 % projected is not "more than" the window
  assert.equal(run('P2', q(claude(10, week(50, 0.5)))).action, 'allow');
});

test('P2: weekly projection needs 10 % of the window elapsed', () => {
  assert.equal(run('P2', q(claude(10, week(9, 0.05)))).action, 'allow');   // would project 180 %
  assert.equal(run('P2', q(claude(10, week(9, 0.09)))).action, 'allow');   // 100 % exactly
  assert.equal(run('P2', q(claude(10, week(20, 0.1)))).action, 'hold');
});

test('unknown quota never holds', () => {
  for (const priority of ['P1', 'P2']) {
    assert.deepEqual(run(priority, q()), { action: 'allow', reason: 'quota unknown' });
    assert.equal(run(priority, q(plan('claude', 'Claude Max', [win('5h', 99)], { stale: true }))).reason, 'quota unknown');
    assert.equal(run(priority, q(plan('claude', 'Claude Max', [win('5h', null)]))).reason, 'quota unknown');
    assert.equal(run(priority, q(plan('claude', 'Claude Max', [win('5h', 0, { expired: true, resetsAt: null })]))).reason, 'quota unknown');
    assert.equal(run(priority, q(plan('claude', 'Claude Max', []))).reason, 'quota unknown');
    assert.equal(run(priority, null).action, 'allow');
  }
  // an unknown 5h window does not hide a weekly overrun
  assert.equal(run('P2', q(plan('claude', 'Claude Max', [win('5h', null), week(30, 0.25)]))).action, 'hold');
});

test('policy is per agent: codex quota does not hold a claude session', () => {
  const cx = plan('codex', 'Codex', [win('5h', 90)]);
  assert.equal(run('P2', q(cx, claude(10)), 'claude').action, 'allow');
  assert.equal(run('P2', q(cx, claude(10)), 'codex').action, 'hold');
});

test('API-key billed Claude is outside the Max quota policy', () => {
  assert.equal(run('P2', q(claude(99)), 'claude', undefined, 'api_key').action, 'allow');
});

test('minimax: 5h percent drives the policy like any plan', () => {
  const mm = (p) => plan('minimax', 'MiniMax', [win('5h', p), { name: 'week', usedPercent: null, unlimited: true, resetsAt: nowS + 3 * DAY }]);
  assert.equal(shortPercent(mm(85)), 85);
  assert.equal(run('P2', q(mm(85)), 'minimax').action, 'hold');
  assert.equal(run('P1', q(mm(85)), 'minimax').action, 'hold');
  assert.equal(run('P0', q(mm(85)), 'minimax').action, 'allow');
  assert.equal(run('P2', q(mm(10)), 'minimax').action, 'allow');
});

test('an unlimited weekly window never triggers the weekly-projection hold', () => {
  const unl = (resetsIn) => plan('minimax', 'MiniMax', [win('5h', 2), { name: 'week', usedPercent: null, unlimited: true, resetsAt: nowS + resetsIn }]);
  for (const resetsIn of [6.9 * DAY, 3.5 * DAY, 0.5 * DAY]) {
    const r = run('P2', q(unl(resetsIn)), 'minimax');
    assert.equal(r.action, 'allow');
    assert.doesNotMatch(r.reason, /run out/);
  }
  assert.equal(weeklyProjection(unl(3 * DAY), NOW), null);
});

test('policyEnabled false allows everything', () => {
  assert.equal(run('P2', q(claude(99)), 'claude', { policyEnabled: false }).action, 'allow');
});

// ---- agent suggestion ----
const cx = (h) => plan('codex', 'Codex', [win('5h', h)]);
const mmp = (h) => plan('minimax', 'MiniMax', [win('5h', h)]);
const sg = (p, quota, cfg) => suggestAgent(p, quota, cfg).agent;

test('suggest P2: MiniMax unless known to be under pressure', () => {
  assert.equal(sg('P2', q(claude(10), cx(10), mmp(10))), 'minimax');
  assert.equal(sg('P2', q(claude(40), cx(20), mmp(90))), 'codex');
  assert.equal(sg('P2', q(claude(10), cx(10), mmp(90))), 'claude');                // tie -> claude
  assert.equal(sg('P2', q()), 'minimax');
});
test('suggest P0: Claude unless it is at 95 % or more', () => {
  assert.equal(sg('P0', q(claude(94), cx(0))), 'claude');
  assert.equal(sg('P0', q(claude(95), cx(30))), 'codex');
  assert.equal(sg('P0', q(claude(97))), 'claude');                                   // nothing else known
  assert.equal(sg('P0', q()), 'claude');
});
test('suggest P1: most headroom among known plans, Claude on ties', () => {
  assert.equal(sg('P1', q(claude(50), cx(20))), 'codex');
  assert.equal(sg('P1', q(claude(20), cx(50))), 'claude');
  assert.equal(sg('P1', q(claude(30), cx(30))), 'claude');
  assert.equal(sg('P1', q(plan('claude', 'Claude Max', [win('5h', 10)], { stale: true }), cx(50))), 'codex');  // stale = unknown
  assert.equal(sg('P1', q()), 'claude');
  assert.match(suggestAgent('P1', q(claude(50), cx(20))).reason, /Codex 5h 20%/);
});

test('limitStopNote: every provider limit stop reads the same, with its reset time when the stop has one', async () => {
  const { limitStopNote } = await import('../public/policy.js');
  assert.equal(limitStopNote({ case: 'error', question: "You've hit your limit · resets 2pm (UTC)" }), 'stopped: session limit, resets 2pm (UTC)');
  assert.equal(limitStopNote({ case: 'error', question: 'Claude usage limit reached | resets Oct 24, 2pm' }), 'stopped: session limit, resets Oct 24, 2pm');
  assert.equal(limitStopNote({ case: 'error', question: "You've hit your limit" }), 'stopped: session limit');
  // the weekly stop of Claude Code 2.x names the window before "limit" (owner, 2026-11-19)
  assert.equal(limitStopNote({ case: 'error', question: "You've hit your weekly limit · resets Nov 21, 2pm (UTC)" }), 'stopped: session limit, resets Nov 21, 2pm (UTC)');
  assert.equal(limitStopNote({ case: 'error', question: "You've hit your Opus limit" }), 'stopped: session limit');
  // MiniMax (mcode) and Codex stops carry the same one message as Claude (owner 2026-12-04)
  assert.equal(limitStopNote({ case: 'error', question: 'Usage limit reached, your prompt is preserved.' }), 'stopped: session limit');
  assert.equal(limitStopNote({ case: 'error', question: '■ usage limit reached, try again at 3pm' }), 'stopped: session limit');
  assert.equal(limitStopNote({ case: 'error', question: 'API Error: 500' }), '');
  assert.equal(limitStopNote({ case: 'continue', question: "You've hit your limit" }), '');
  assert.equal(limitStopNote(null), '');
});
