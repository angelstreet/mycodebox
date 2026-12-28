// Discovery budget: subscriptions-only fill order, fresh Claude readings, OpenCode month cap, metered hard-exclude.
// Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp } from './helpers-tmp.js';
import {
  FILL_ORDER, RESERVED_FOR_OWNER, CAP_RANGE_PCT, isMeteredSeat, isReservedSeat,
  refreshingSeats, checkBudget, budgetView, consumedPoolPct,
} from '../discovery-budget.js';

const NOW = Date.parse('2026-12-28T12:00:00Z');
const CFG = { capPct: 15, claudeFreshMs: 15 * 60e3, opencodeMonthLimitPct: 85 };

function quotaAt(over = {}) {
  const base = {
    at: NOW,
    plans: [
      { plan: 'minimax', at: NOW, stale: false, windows: [{ name: '5h', usedPercent: 41 }] },
      { plan: 'codex', at: NOW, stale: false, windows: [{ name: 'week', usedPercent: 22 }] },
      {
        plan: 'claude', accounts: [
          { id: 'default', at: NOW, windows: [{ name: '5h', usedPercent: 5 }, { name: 'week', usedPercent: 10 }] },
          { id: 'team1', at: NOW, windows: [{ name: '5h', usedPercent: 10 }, { name: 'week', usedPercent: 30 }] },
          { id: 'team2', at: NOW - 20 * 60e3, windows: [{ name: 'week', usedPercent: 40 }] },
        ],
      },
      { plan: 'opencode', at: NOW, stale: false, windows: [{ name: 'month', usedPercent: 63 }] },
    ],
  };
  return { ...base, ...over };
}

test('locked fill order: subscriptions only, no metered seats, Claude default reserved', () => {
  assert.deepEqual([...FILL_ORDER], ['minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go']);
  assert.deepEqual([...CAP_RANGE_PCT], [10, 15]);
  assert.deepEqual([...RESERVED_FOR_OWNER], ['claude:default']);
  assert.equal(isMeteredSeat('anthropic-api:a'), true);
  assert.equal(isMeteredSeat('anthropic-api:b'), true);
  assert.equal(isMeteredSeat('openrouter'), true);
  assert.equal(isMeteredSeat('openrouter:any'), true);
  assert.equal(isMeteredSeat('minimax'), false);
  assert.equal(isMeteredSeat('claude:team1'), false);
  assert.equal(isReservedSeat('claude:default'), true);
  assert.equal(isReservedSeat('claude:team1'), false);

  const seats = refreshingSeats({ config: CFG, quota: quotaAt(), claudeAccounts: null, stateDir: null, now: NOW });
  assert.deepEqual(seats.map((s) => s.seat), ['minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go']);
  assert.equal(seats.some((s) => /metered|anthropic-api|openrouter|claude:default/.test(s.seat)), false);
  assert.equal(seats.every((s) => s.kind === 'refreshing'), true);
});

test('budget view shape: no meteredSpendGuard, fresh Claude only, nextSeat by fill order', () => {
  const view = budgetView({ config: CFG, quota: quotaAt(), claudeAccounts: null, stateDir: null, now: NOW, usedPct: 6.4 });
  assert.equal(view.capPct, 15);
  assert.deepEqual(view.capRangePct, [10, 15]);
  assert.equal(view.pool.usedPct, 6.4);
  assert.equal(view.pool.remainingPct, 8.6);
  assert.equal(typeof view.pool.basis, 'string');
  assert.equal('meteredSpendGuard' in view, false);
  assert.equal('metered' in view, false);
  assert.deepEqual(view.reservedForOwner, ['claude:default']);
  assert.equal(view.nextSeat, 'minimax');
  const bySeat = Object.fromEntries(view.fillOrder.map((s) => [s.seat, s]));
  assert.equal(bySeat.minimax.eligible, true);
  assert.equal(bySeat.minimax.fresh, true);
  assert.equal(bySeat.minimax.usedPct, 41);
  assert.equal(bySeat.codex.usedPct, 22);
  assert.equal(bySeat['claude:team1'].eligible, true);
  assert.equal(bySeat['claude:team1'].usedPct, 30);
  assert.equal(bySeat['claude:team2'].eligible, false);
  assert.equal(bySeat['claude:team2'].fresh, false);
  assert.equal(bySeat['claude:team2'].why, 'reading older than 15 min');
  assert.equal(bySeat['opencode-go'].eligible, true);
  assert.equal(bySeat['opencode-go'].monthPct, 63);
  assert.equal(bySeat['opencode-go'].monthLimitPct, 85);
  assert.equal(view.fillOrder.some((s) => /anthropic|openrouter/.test(s.seat)), false);
  // a shorter exhausted OpenCode window blocks the seat even when month usage is below 85%
  const qShort = quotaAt();
  qShort.plans[3] = { plan: 'opencode', at: NOW, stale: false, windows: [{ name: 'month', usedPercent: 40 }, { name: '5h', usedPercent: 99 }] };
  const shortSeats = Object.fromEntries(refreshingSeats({ config: CFG, quota: qShort, claudeAccounts: null, stateDir: null, now: NOW }).map((s) => [s.seat, s]));
  assert.equal(shortSeats['opencode-go'].eligible, false);
  assert.match(shortSeats['opencode-go'].why, /exhausted/);
});

test('Claude team1/team2 fall back to fresh rate files, never default, and respect marks', () => {
  const dir = tmp('disc-budget-');
  fs.writeFileSync(path.join(dir, 'claude-rate-limits.team1.json'), JSON.stringify({ at: NOW, rate_limits: { five_hour: { used_percentage: 12 }, seven_day: { used_percentage: 24 } } }));
  fs.writeFileSync(path.join(dir, 'claude-rate-limits.team2.json'), JSON.stringify({ at: NOW - 3 * 60e3, rate_limits: { five_hour: { used_percentage: 48 } } }));
  const accounts = { accounts: [
    { id: 'default', at: NOW, windows: [{ name: '5h', usedPercent: 0 }] },
    { id: 'team1', at: null, windows: [] },
    { id: 'team2', at: null, windows: [] },
  ] };
  const quota = { at: NOW, plans: [] };
  const seats = refreshingSeats({ config: CFG, quota, claudeAccounts: accounts, stateDir: dir, now: NOW });
  const bySeat = Object.fromEntries(seats.map((s) => [s.seat, s]));
  assert.equal(bySeat['claude:team1'].eligible, true);
  assert.equal(bySeat['claude:team1'].usedPct, 24);
  assert.equal(bySeat['claude:team2'].eligible, true);
  assert.equal(bySeat['claude:team2'].usedPct, 48);
  assert.equal(seats.some((s) => s.seat === 'claude:default'), false);

  // an old rate file or an exhausted mark makes the seat ineligible
  fs.writeFileSync(path.join(dir, 'claude-rate-limits.team1.json'), JSON.stringify({ at: NOW - 16 * 60e3, rate_limits: { five_hour: { used_percentage: 12 } } }));
  accounts.accounts[2] = { id: 'team2', at: NOW, windows: [{ name: 'week', usedPercent: 50 }], mark: { until: NOW + 3600e3 }, exhausted: true };
  const seats2 = Object.fromEntries(refreshingSeats({ config: CFG, quota, claudeAccounts: accounts, stateDir: dir, now: NOW }).map((s) => [s.seat, s]));
  assert.equal(seats2['claude:team1'].eligible, false);
  assert.equal(seats2['claude:team1'].fresh, false);
  assert.equal(seats2['claude:team2'].eligible, false);
  assert.equal(seats2['claude:team2'].exhausted, undefined);
});

test('seat selection skips stale/exhausted seats and enforces OpenCode under 85% of month', () => {
  const q = quotaAt();
  q.plans[0] = { plan: 'minimax', at: NOW, stale: true, windows: [{ name: '5h', usedPercent: 10 }] };
  q.plans[1] = { plan: 'codex', at: NOW, stale: false, windows: [{ name: 'week', usedPercent: 99 }] };
  q.plans[2].accounts = [
    { id: 'team1', at: NOW - 30 * 60e3, windows: [{ name: 'week', usedPercent: 10 }] },
    { id: 'team2', at: NOW, windows: [{ name: 'week', usedPercent: 70 }] },
  ];
  let res = checkBudget({ config: CFG, quota: q, stateDir: null, now: NOW, estimate: { poolPct: 1 } });
  assert.equal(res.ok, true);
  assert.equal(res.seat, 'claude:team2');

  q.plans[2].accounts = [];
  res = checkBudget({ config: CFG, quota: q, stateDir: null, now: NOW, estimate: { poolPct: 1 } });
  assert.equal(res.ok, true);
  assert.equal(res.seat, 'opencode-go');

  q.plans[3] = { plan: 'opencode', at: NOW, stale: false, windows: [{ name: 'month', usedPercent: 85 }] };
  res = checkBudget({ config: CFG, quota: q, stateDir: null, now: NOW, estimate: { poolPct: 1 } });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'POOL_EXHAUSTED');
  assert.equal(res.stage, 5);

  q.plans[3] = { plan: 'opencode', at: NOW, stale: false, windows: [{ name: 'month', usedPercent: 84 }] };
  res = checkBudget({ config: CFG, quota: q, stateDir: null, now: NOW, estimate: { poolPct: 1 } });
  assert.equal(res.ok, true);
  assert.equal(res.seat, 'opencode-go');
});

test('metered seats, reserved seats and USD are hard-excluded with BUDGET_EXCEEDED', () => {
  for (const seat of ['anthropic-api:a', 'anthropic-api:b', 'openrouter', 'openrouter:any']) {
    const res = checkBudget({ config: CFG, quota: quotaAt(), stateDir: null, now: NOW, estimate: { poolPct: 1, seat } });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'BUDGET_EXCEEDED');
    assert.equal(res.stage, 5);
  }
  const reserved = checkBudget({ config: CFG, quota: quotaAt(), stateDir: null, now: NOW, estimate: { poolPct: 1, seat: 'claude:default' } });
  assert.equal(reserved.ok, false);
  assert.equal(reserved.code, 'BUDGET_EXCEEDED');
  const usd = checkBudget({ config: CFG, quota: quotaAt(), stateDir: null, now: NOW, estimate: { poolPct: 1, usd: 0.5 } });
  assert.equal(usd.ok, false);
  assert.equal(usd.code, 'BUDGET_EXCEEDED');
  // a metered hint is rejected even when refreshing seats are down: BUDGET_EXCEEDED, not POOL_EXHAUSTED
  const none = checkBudget({ config: CFG, quota: { at: NOW, plans: [] }, stateDir: null, now: NOW, estimate: { poolPct: 1, seat: 'openrouter' } });
  assert.equal(none.code, 'BUDGET_EXCEEDED');
});

test('pool cap 10-15%: estimate over remaining pool is BUDGET_EXCEEDED', () => {
  const q = quotaAt();
  let res = checkBudget({ config: { ...CFG, capPct: 10 }, quota: q, stateDir: null, now: NOW, estimate: { poolPct: 2, seat: 'minimax' }, usedPct: 9 });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'BUDGET_EXCEEDED');
  res = checkBudget({ config: { ...CFG, capPct: 10 }, quota: q, stateDir: null, now: NOW, estimate: { poolPct: 1, seat: 'minimax' }, usedPct: 9 });
  assert.equal(res.ok, true);
  assert.equal(res.seat, 'minimax');   // seat is only a hint: the server picks by fill order
  res = checkBudget({ config: { ...CFG, capPct: 10 }, quota: q, stateDir: null, now: NOW, estimate: { poolPct: 1, seat: 'opencode-go' }, usedPct: 0 });
  assert.equal(res.ok, true);
  assert.equal(res.seat, 'minimax');
  // a zero/missing estimate cannot bypass the pool cap
  res = checkBudget({ config: CFG, quota: q, stateDir: null, now: NOW, estimate: { poolPct: 0, seat: null }, usedPct: 0 });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'BUDGET_EXCEEDED');
});

test('consumedPoolPct counts queued reservations and approved/handed_off runs', () => {
  const ps = [
    { status: 'boss_review', poolPct: 5 },
    { status: 'queued', poolPct: 5 },
    { status: 'approved', poolPct: 1.8 },
    { status: 'handed_off', poolPct: 2.5 },
    { status: 'declined', poolPct: 4 },
    { status: 'gated_out', poolPct: 4 },
  ];
  assert.equal(consumedPoolPct(ps), 9.3);
  // approved/handed_off shares age out after the activity window; queued reservations stay counted
  const old = new Date(NOW - 8 * 86400e3).toISOString();
  const aged = [
    { status: 'handed_off', poolPct: 5, decision: { at: old } },
    { status: 'approved', poolPct: 4, decision: { at: old } },
    { status: 'queued', poolPct: 3, promotedAt: old },
    { status: 'handed_off', poolPct: 2, decision: { at: new Date(NOW - 86400e3).toISOString() } },
  ];
  assert.equal(consumedPoolPct(aged, NOW), 5);
});
