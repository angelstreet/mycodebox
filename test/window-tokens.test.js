// The token tally inside each plan window (usage/window-tokens.js): which plan a row burned, which window it falls
// in, and the per-account split for Claude. Pure rows in, sums out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { planOfRow, windowSpan, windowTokenSums, readQuotaPlans } from '../usage/window-tokens.js';
import { tmp } from './helpers-tmp.js';

const T0 = 1_800_000_000_000;   // ms
const H = 3600000, D = 86400000;
const row = (agent, model, ts, usage, extra = {}) => ({ agent, model, ts, usage, ...extra });

test('the model decides the plan; the agent is only the fallback', () => {
  assert.equal(planOfRow(row('claude', 'claude-opus-5-5', T0)), 'claude');
  assert.equal(planOfRow(row('claude', 'gpt-6-sol', T0)), 'codex');
  assert.equal(planOfRow(row('claude', 'MiniMax-M4', T0)), 'minimax');
  assert.equal(planOfRow(row('claude', 'minimax-m3', T0)), 'minimax');
  assert.equal(planOfRow(row('claude', 'opencode-go/deepseek-v4.1-flash', T0)), 'opencode');
  assert.equal(planOfRow(row('opencode', 'openrouter/deepseek/deepseek-v4.1-flash', T0)), 'opencode');   // a legacy Go id
  assert.equal(planOfRow(row('codex', 'unknown', T0)), 'codex');
  assert.equal(planOfRow(row('minimax', 'A', T0)), 'minimax');
  // not the subscription: OpenCode's free tier, OpenRouter's pay-per-token, the manager's own calls
  assert.equal(planOfRow(row('opencode', 'openrouter/nvidia/nemotron-3.5-super-vl:free', T0)), null);
  assert.equal(planOfRow(row('claude', 'some-openrouter-model', T0)), null);
  assert.equal(planOfRow(row('manager', 'minimax-m3', T0)), null);
});

test('a window runs from reset minus its length; unlimited, expired and unknown names have no span', () => {
  assert.deepEqual(windowSpan({ name: '5h', resetsAt: (T0 + H) / 1000 }), { from: T0 - 4 * H, to: T0 + H });
  assert.deepEqual(windowSpan({ name: 'week', resetsAt: (T0 + D) / 1000 }), { from: T0 - 6 * D, to: T0 + D });
  assert.deepEqual(windowSpan({ name: 'custom', minutes: 120, resetsAt: (T0 + H) / 1000 }), { from: T0 - H, to: T0 + H });
  assert.equal(windowSpan({ name: '5h', unlimited: true, resetsAt: (T0 + H) / 1000 }), null);
  assert.equal(windowSpan({ name: '5h', expired: true }), null);
  assert.equal(windowSpan({ name: 'weird', resetsAt: (T0 + H) / 1000 }), null);
  assert.equal(windowSpan({ name: '5h' }), null);
});

test('sums each plan window, splits Claude per seat, skips rows outside every window', () => {
  const plans = [
    { plan: 'codex', windows: [{ name: '5h', resetsAt: (T0 + H) / 1000 }, { name: 'week', resetsAt: (T0 + D) / 1000 }] },
    { plan: 'claude', windows: [], accounts: [
      { id: 'max', windows: [{ name: '5h', resetsAt: (T0 + H) / 1000 }] },
      { id: 'team1', windows: [{ name: '5h', resetsAt: (T0 + H) / 1000 }] },
    ] },
    { plan: 'minimax', windows: [{ name: '5h', unlimited: true }] },
  ];
  const map = { s1: [{ account: 'max', at: 0 }], s2: [{ account: 'team1', at: 0 }] };
  const records = [
    row('codex', 'gpt-6.1-sol', T0, { input: 6, output: 4 }),                       // 10 -> codex
    row('claude', 'gpt-6-sol', T0, { input: 50 }),                                  // 50 -> codex (a Claude Code session on a gpt model)
    row('claude', 'claude-opus-5-5', T0, { input: 12, cache_read: 8 }, { session: 's1' }),   // 20 -> max
    row('claude', 'claude-sonnet-5-5', T0, { output: 30 }, { session: 's2' }),      // 30 -> team1
    row('claude', 'claude-opus-5-5', T0, { input: 40 }, { session: 'nobody' }),     // no account: skipped
    row('minimax', 'MiniMax-M3', T0, { input: 99 }),                                // unlimited window: no bucket
    row('claude', 'claude-opus-5-5', T0 - 6 * H, { input: 1000 }, { session: 's1' }),   // outside the 5h window
    row('manager', 'minimax-m3', T0, { input: 500 }),
  ];
  const out = windowTokenSums(records, plans, map, { now: T0, backfillDays: 1 });
  assert.equal(out.plans.codex.windows['5h'].tokens, 60);
  assert.equal(out.plans.codex.windows.week.tokens, 60);
  assert.equal(out.plans.claude.accounts.max.windows['5h'].tokens, 20);
  assert.equal(out.plans.claude.accounts.team1.windows['5h'].tokens, 30);
  assert.deepEqual(out.plans.minimax.windows, {});   // unlimited: nothing to measure
  // the weekly window opened six days ago, before a one-day retention: its sum is a floor
  assert.equal(out.plans.codex.windows.week.partial, true);
  assert.equal(out.plans.codex.windows['5h'].partial, undefined);
  assert.equal(out.plans.codex.windows['5h'].since, T0 - 4 * H);
});

test('the quota snapshot is read as plans, and a missing or broken file is null', async () => {
  const dir = tmp('window-tokens-');
  const file = join(dir, 'quota-windows.json');
  assert.equal(await readQuotaPlans(file), null);
  await fs.writeFile(file, '{"at":1,"plans":[{"plan":"codex","windows":[]}]}');
  assert.deepEqual(await readQuotaPlans(file), [{ plan: 'codex', windows: [] }]);
  await fs.writeFile(file, '{"plans":');
  assert.equal(await readQuotaPlans(file), null);
  assert.equal(await readQuotaPlans(null), null);
});
