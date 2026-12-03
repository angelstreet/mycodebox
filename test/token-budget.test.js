import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BUDGET_DEFAULTS, budgetConfig, sessionTotals, overBudget, isWorkingRefusal, createTokenBudget, fmtTokens } from '../token-budget.js';

const row = (label, ts, agent = 'minimax', usage = {}) => ({ label, agent, ts, session: label, usage: { input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, ...usage } });
const NOW = 1_800_000_000_000;

test('pure: the settings come from manager.json and a park below the warn line is raised', () => {
  assert.equal(budgetConfig({}).warn, BUDGET_DEFAULTS.warn);
  assert.equal(budgetConfig({}).park, BUDGET_DEFAULTS.park);
  assert.equal(budgetConfig({}).agents.join(','), 'minimax');
  assert.equal(budgetConfig({ warn: 10e6, park: 5e6 }).park, 10e6, 'a park below the warn line is nonsense');
  assert.equal(budgetConfig({ warn: 30e6 }).warn, 30e6);
  assert.equal(budgetConfig({ agents: ['claude', 'manager'] }).agents.join(','), 'claude', 'the manager is never covered');
  assert.equal(budgetConfig({ agents: [] }).agents.join(','), '');
});

test('pure: the tokens of every session in the window, cached reads included', () => {
  const rows = [
    row('a', NOW - 3600e3, 'minimax', { input: 100, output: 50, cache_read: 1000 }),
    row('a', NOW - 60e3, 'minimax', { cache_read: 2000, cache_write_5m: 500 }),
    row('b', NOW - 120e3, 'minimax', { input: 10 }),
    row('c', NOW - 60e3, 'manager', { input: 999 }),
    row('d', NOW - 60e3, 'claude', { input: 999 }),
  ];
  const t = sessionTotals(rows, NOW - 24 * 3600e3, NOW, { agents: ['minimax'] });
  assert.equal(t.get('a').tokens, 3650);
  assert.equal(t.get('a').calls, 2);
  assert.equal(t.get('b').tokens, 10);
  assert.equal(t.has('c'), false, 'the manager is not a session');
  assert.equal(t.has('d'), false, 'only the covered agents count');
  const all = sessionTotals(rows, NOW - 24 * 3600e3, NOW, { agents: [] });
  assert.equal(all.get('d').tokens, 999, 'an empty scope covers every agent but the manager');
  assert.equal(all.has('c'), false);
});

test('pure: the sessions over the line, most expensive first', () => {
  const t = new Map([['small', { session: 'small', tokens: 1e6 }], ['big', { session: 'big', tokens: 90e6 }], ['mid', { session: 'mid', tokens: 26e6 }]]);
  const over = overBudget(t, budgetConfig({})).map((e) => e.session);
  assert.deepEqual(over, ['big', 'mid']);
});

test('pure: only a refusal that says the session is working may be forced', () => {
  assert.equal(isWorkingRefusal(['board state is working']), true);
  assert.equal(isWorkingRefusal(['running child process: node foo.js']), true);
  assert.equal(isWorkingRefusal(['1 background job(s) reported']), true);
  assert.equal(isWorkingRefusal(['holds vpt-lease: vpt-pi1']), false, 'a lease is the owner\'s call');
  assert.equal(isWorkingRefusal(['a terminal is attached']), false);
  assert.equal(isWorkingRefusal([]), false);
});

test('the watcher warns at the warn line and parks at the park line', async () => {
  const events = [], parked = [];
  const rows = [row('runaway', NOW - 60e3, 'minimax', { cache_read: 61e6 })];
  const b = createTokenBudget({
    cfg: () => budgetConfig({ warn: 25e6, park: 60e6 }),
    readRows: () => rows,
    park: async (name, opts) => { parked.push({ name, opts }); return { parked: { cwd: '/tmp/wt' } }; },
    record: async (e) => { events.push(e); },
    now: () => NOW,
  });
  await b.tick();
  assert.equal(parked.length, 1);
  assert.equal(parked[0].name, 'runaway');
  assert.equal(parked[0].opts.limitStop, true, 'a session that is merely working is parkable');
  assert.ok(events.some((e) => e.key === 'runaway:token-budget-warn'));
  assert.ok(events.some((e) => e.key === 'runaway:token-budget-park'));
});

test('the watcher only warns between the two lines', async () => {
  const events = [], parked = [];
  const b = createTokenBudget({
    cfg: () => budgetConfig({ warn: 25e6, park: 60e6 }),
    readRows: () => [row('warm', NOW - 60e3, 'minimax', { cache_read: 30e6 })],
    park: async (name) => { parked.push(name); return {}; },
    record: async (e) => { events.push(e); },
    now: () => NOW,
  });
  await b.tick();
  assert.equal(parked.length, 0, 'a session under the park line keeps running');
  assert.equal(events.filter((e) => e.key === 'warm:token-budget-warn').length, 1);
});

test('the watcher does not repeat the warning inside the cooldown', async () => {
  const events = [];
  let t = NOW;
  const b = createTokenBudget({
    cfg: () => budgetConfig({ warn: 25e6, park: 60e6 }),
    readRows: () => [row('warm', t - 60e3, 'minimax', { cache_read: 30e6 })],
    park: async () => ({}),
    record: async (e) => { events.push(e); },
    now: () => t,
  });
  await b.tick();
  t += 60_000;
  await b.tick();
  assert.equal(events.length, 1, 'the second tick inside the hour says nothing');
  t += 61 * 60_000;
  await b.tick();
  assert.equal(events.length, 2, 'after the cooldown it warns again');
});

test('a park refused because the session holds a lease is reported, not forced', async () => {
  const events = [], parked = [];
  let t = NOW;
  const b = createTokenBudget({
    cfg: () => budgetConfig({ warn: 25e6, park: 60e6 }),
    readRows: () => [row('leased', t - 60e3, 'minimax', { cache_read: 61e6 })],
    park: async (name, opts) => { parked.push({ name, opts }); const e = new Error('not parked'); e.reasons = ['holds vpt-lease: vpt-pi1']; throw e; },
    record: async (e) => { events.push(e); },
    now: () => t,
  });
  await b.tick();
  t += 11 * 60_000;   // after the grace between two attempts
  await b.tick();
  assert.ok(parked.length >= 2, 'the park was retried');
  assert.ok(parked.every((p) => p.opts.limitStop === true), 'the budget never forces a park');
  assert.equal(events.filter((e) => e.key === 'leased:token-budget-park').length, 0, 'nothing was parked');
  assert.ok(events.some((e) => e.key === 'leased:token-budget-park-refused'), 'the owner is told why');
  assert.match(events.find((e) => e.key === 'leased:token-budget-park-refused').body, /lease/);
});

test('a refused park is retried after the grace', async () => {
  const parked = [];
  let t = NOW;
  const b = createTokenBudget({
    cfg: () => budgetConfig({ warn: 25e6, park: 60e6 }),
    readRows: () => [row('busy', t - 60e3, 'minimax', { cache_read: 61e6 })],
    park: async (name) => {
      parked.push({ name, at: t });
      const e = new Error('not parked'); e.reasons = ['running child process: node foo.js']; throw e;
    },
    record: async () => {},
    now: () => t,
  });
  await b.tick();
  assert.equal(parked.length, 1);
  t += 60_000;
  await b.tick();
  assert.equal(parked.length, 1, 'inside the grace nothing is retried');
  t += 11 * 60_000;
  await b.tick();
  assert.equal(parked.length, 2, 'after the grace the park is tried again');
});

test('a session under the line is never touched', async () => {
  const parked = [];
  const b = createTokenBudget({
    cfg: () => budgetConfig({ warn: 25e6, park: 60e6 }),
    readRows: () => [row('small', NOW - 60e3, 'minimax', { cache_read: 1000 })],
    park: async (name) => { parked.push(name); return {}; },
    record: async () => {},
    now: () => NOW,
  });
  await b.tick();
  assert.equal(parked.length, 0);
});

test('pure: the token counts read as tokens', () => {
  assert.equal(fmtTokens(25e6), '25M');
  assert.equal(fmtTokens(1.5e6), '1.5M');
  assert.equal(fmtTokens(900e3), '900k');
});

test('a session that stopped spending is not parked and not warned about', async () => {
  const events = [], parked = [];
  const b = createTokenBudget({
    cfg: () => budgetConfig({ warn: 25e6, park: 60e6 }),
    readRows: () => [row('finished', NOW - 5 * 3600e3, 'minimax', { cache_read: 98e6 })],
    park: async (name) => { parked.push(name); return {}; },
    record: async (e) => { events.push(e); },
    now: () => NOW,
  });
  await b.tick();
  assert.equal(parked.length, 0, 'a session that ended five hours ago is not parked');
  assert.equal(events.length, 0, 'and it is not warned about either');
});

test('a session the board says is done is not parked', async () => {
  const events = [], parked = [];
  const b = createTokenBudget({
    cfg: () => budgetConfig({ warn: 25e6, park: 60e6 }),
    readRows: () => [row('justdone', NOW - 60e3, 'minimax', { cache_read: 70e6 })],
    park: async (name) => { parked.push(name); return {}; },
    record: async (e) => { events.push(e); },
    stateOf: (n) => (n === 'justdone' ? 'done' : 'working'),
    now: () => NOW,
  });
  await b.tick();
  assert.equal(parked.length, 0, 'the board says it finished');
  assert.equal(events.length, 0);
});

test('a running session over the line is parked', async () => {
  const parked = [];
  const b = createTokenBudget({
    cfg: () => budgetConfig({ warn: 25e6, park: 60e6 }),
    readRows: () => [row('burning', NOW - 60e3, 'minimax', { cache_read: 70e6 })],
    park: async (name, opts) => { parked.push({ name, opts }); return { parked: { cwd: '/tmp/wt' } }; },
    record: async () => {},
    stateOf: () => 'working',
    now: () => NOW,
  });
  await b.tick();
  assert.equal(parked.length, 1);
  assert.equal(parked[0].name, 'burning');
});
