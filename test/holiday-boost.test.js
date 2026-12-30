// Holiday boost: an explicitly configured, expiring exception for the owner-reserved Claude default
// account and the Discovery daily cap. Synthetic data only; temp state dirs only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import {
  HOLIDAY_BOOST_DEADLINE, HOLIDAY_BOOST_FRESH_MS, validateHolidayBoostInput, normalizeHolidayBoost,
  boostActive, effectiveDailyCap, holidayStatus, readDefaultUsage, readHolidayBoostFile,
} from '../holiday-boost.js';
import {
  normalize, createClaudeAccounts, pickAccount, usableAccounts, activeAccount, accountsHealth,
  holidayAccountDecision, nonOwnerAccountAllowed, rateFile,
} from '../claude-accounts.js';
import { createDiscoveryStore, fingerprintOf } from '../discovery.js';
import { budgetView, checkBudget, refreshingSeats, FILL_ORDER } from '../discovery-budget.js';
import { checkDailyCap } from '../discovery-gate.js';
import { createClaudeRotation } from '../claude-rotation.js';
import { createManagerRotation } from '../manager-rotation.js';

const NOW = Date.parse('2026-12-28T12:00:00Z');
const DAY = 86400e3;
const UNTIL = HOLIDAY_BOOST_DEADLINE;
const BOOST = { until: UNTIL, weekMax: 60, fiveHourMax: 50, dailyCap: 4 };
const ACTIVE_BOOST = { until: '2099-01-01T00:00:00Z', weekMax: 60, fiveHourMax: 50, dailyCap: 4 };
const EXPIRED_BOOST = { until: '2000-01-01T00:00:00Z', weekMax: 60, fiveHourMax: 50, dailyCap: 4 };

function quotaFresh(at = NOW) {
  return {
    at,
    plans: [
      { plan: 'minimax', at, stale: false, windows: [{ name: '5h', usedPercent: 10 }] },
      { plan: 'codex', at, stale: false, windows: [{ name: 'week', usedPercent: 10 }] },
      { plan: 'opencode', at, stale: false, windows: [{ name: 'month', usedPercent: 40 }] },
    ],
  };
}

function writeRate(dir, id, { five = 20, week = 30, at = NOW, resets5 = (NOW + 3600e3) / 1000, resetsW = (NOW + 7 * DAY) / 1000 } = {}) {
  const file = rateFile(dir, id);
  fs.writeFileSync(file, JSON.stringify({ at, rate_limits: {
    five_hour: { used_percentage: five, resets_at: resets5 },
    seven_day: { used_percentage: week, resets_at: resetsW },
  } }));
}

function accountRig({ boost = BOOST, active = 'team1', marks = {}, reserve = ['default'], rates = {} } = {}) {
  const dir = tmp('holiday-acct-');
  const home = path.join(dir, 'home'); fs.mkdirSync(home, { recursive: true });
  const accounts = [{ id: 'default', label: 'Default', configDir: null }];
  for (const id of ['team1', 'team2']) {
    const d = path.join(dir, id); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, '.credentials.json'), '{}');
    accounts.push({ id, label: id, configDir: d });
  }
  const file = path.join(dir, 'claude-accounts.json');
  const cfg = { auto: true, autoSwapSessions: true, active, accounts, marks, reserveForOwner: reserve, ...(boost ? { holidayBoost: boost } : {}) };
  fs.writeFileSync(file, JSON.stringify(cfg));
  for (const [id, r] of Object.entries(rates)) writeRate(dir, id, r);
  const m = createClaudeAccounts({ file, stateDir: dir, home, now: () => NOW });
  return { dir, home, file, accounts, m };
}

function baseProposal(i, title = `Synthetic idea ${i}`) {
  const p = {
    project: 'mycodebox', kind: 'frontend', title, summary: 'Synthetic summary.',
    proposer: { kind: 'grokbot', id: 'codegrok', label: 'CodeGrok' },
    goal: { file: 'docs/GOALS.md', bullet: 'G1', text: 'Autonomy by default' },
    artifact: { type: 'mockup', mockup: { page: `/p/holiday-${i}/`, standalone: true } },
  };
  return {
    id: `dsc-holiday-${i}`, fingerprint: fingerprintOf(p), ...p,
    estimate: { poolPct: 1.5, seat: null, usd: 0 },
    status: 'boss_review', seat: 'minimax', seatLabel: 'MiniMax', poolPct: 1.5, usd: 0,
    gate: [], rejection: null, bossReview: null, decision: null, promotedAt: null, taskId: null,
    createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(),
    history: [{ at: new Date(NOW).toISOString(), actor: 'codegrok', from: 'new', to: 'boss_review' }],
  };
}

async function promoteMany(store, n, at) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const rec = baseProposal(i, `Synthetic idea ${i} at ${at}`);
    await store.createProposal(rec);
    out.push(await store.promote(rec.id, { at }));
  }
  return out;
}

test('holidayBoost validation, expiry and effective daily cap before/at/after until', () => {
  assert.deepEqual(validateHolidayBoostInput(BOOST), BOOST);
  assert.equal(validateHolidayBoostInput(null), null);
  assert.equal(normalizeHolidayBoost({ until: UNTIL, weekMax: 60 }), null, 'missing guard is invalid, never active');
  assert.equal(normalizeHolidayBoost({ until: 'not a date', weekMax: 60, fiveHourMax: 50 }), null);
  for (const bad of [
    { until: UNTIL, weekMax: 60 },
    { until: UNTIL, weekMax: 60, fiveHourMax: 50, dailyCap: 5 },
    { until: UNTIL, weekMax: 60, fiveHourMax: 50, dailyCap: 1.5 },
    { until: UNTIL, weekMax: 101, fiveHourMax: 50 },
    { until: UNTIL, weekMax: 60, fiveHourMax: -1 },
    { until: UNTIL, weekMax: 60, fiveHourMax: 50, extra: 1 },
    'not an object',
  ]) assert.equal(normalizeHolidayBoost(bad), null, JSON.stringify(bad));
  assert.throws(() => validateHolidayBoostInput({ until: UNTIL, weekMax: 60, fiveHourMax: 50, dailyCap: 5 }), (e) => e.status === 400);

  const untilMs = Date.parse(UNTIL);
  assert.equal(boostActive(BOOST, untilMs - 1), true);
  assert.equal(boostActive(BOOST, untilMs), false, 'expiry is evaluated at read time: now < until');
  assert.equal(boostActive(BOOST, untilMs + 1), false);
  assert.equal(effectiveDailyCap({ baseCap: 2, boost: BOOST, now: untilMs - 1 }), 4);
  assert.equal(effectiveDailyCap({ baseCap: 2, boost: BOOST, now: untilMs }), 2);
  assert.equal(effectiveDailyCap({ baseCap: 2, boost: BOOST, now: untilMs + 1 }), 2);
  assert.equal(effectiveDailyCap({ baseCap: 2, boost: null, now: NOW }), 2);
  // no dailyCap override -> base cap while routing boost is active
  assert.equal(effectiveDailyCap({ baseCap: 2, boost: { until: UNTIL, weekMax: 60, fiveHourMax: 50 }, now: NOW }), 2);
});

test('holidayStatus: guards are strict (week >= weekMax or 5h >= fiveHourMax skips default); missing/stale fails closed', () => {
  const usageAt = (five, week, at = NOW) => readDefaultUsage({ stateDir: makeRateDir({ five, week, at }), now: NOW });
  const status = (usage, now = NOW) => holidayStatus({ boost: BOOST, usage, now, baseDailyCap: 2 });
  assert.equal(status(usageAt(49.9, 59.9)).defaultEligible, true);
  const weekAt = status(usageAt(10, 60));
  assert.equal(weekAt.defaultEligible, false);
  assert.match(weekAt.reason, /week usage 60% >= 60%/);
  const fiveAt = status(usageAt(50, 10));
  assert.equal(fiveAt.defaultEligible, false);
  assert.match(fiveAt.reason, /5h usage 50% >= 50%/);
  const expired = holidayStatus({ boost: BOOST, usage: usageAt(10, 10), now: Date.parse(UNTIL), baseDailyCap: 2 });
  assert.equal(expired.active, false);
  assert.equal(expired.defaultEligible, false);
  assert.equal(expired.effectiveDailyCap, 2);
  const missing = status({ ok: false, fresh: false, reason: 'default usage missing' });
  assert.equal(missing.defaultEligible, false);
  assert.equal(status(usageAt(10, 10, NOW - HOLIDAY_BOOST_FRESH_MS)).defaultEligible, false, 'stale reading fails closed');
  assert.equal(status(usageAt(10, 10, NOW - HOLIDAY_BOOST_FRESH_MS + 1)).defaultEligible, true, 'fresh inside 15 min');
});

function makeRateDir({ five = 20, week = 30, at = NOW } = {}) {
  const dir = tmp('holiday-rate-');
  writeRate(dir, 'default', { five, week, at });
  return dir;
}

test('Discovery daily cap: boost allows 4 proposals then DAILY_CAP_REACHED on the 5th; at/after expiry it is 2', async () => {
  // Synthetic until inside the same Europe/Berlin day so all promotedAt values share the day.
  const until = Date.parse('2026-12-28T13:00:00Z');
  const untilIso = new Date(until).toISOString();
  const dir = tmp('holiday-disc-');
  fs.writeFileSync(path.join(dir, 'claude-accounts.json'), JSON.stringify({ accounts: [{ id: 'default' }], holidayBoost: { until: untilIso, weekMax: 60, fiveHourMax: 50, dailyCap: 4 } }));
  let clock = Date.parse('2026-12-28T12:00:00Z');
  const store = createDiscoveryStore({ stateDir: dir, now: () => clock });
  assert.equal((await store.promotedToday(clock)).cap, 4);
  assert.equal((await store.config()).dailyCap, 2, 'base setting stays 2');
  assert.equal((await store.config()).effectiveDailyCap, 4);
  const four = await promoteMany(store, 4, clock);
  assert.deepEqual(four.map((r) => r.ok), [true, true, true, true]);
  const fifth = baseProposal(9, 'Synthetic fifth');
  await store.createProposal(fifth);
  const blocked = await store.promote(fifth.id, { at: clock });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.code, 'DAILY_CAP_REACHED');
  assert.equal(blocked.promotedToday, 4);
  assert.equal(blocked.cap, 4);

  // At expiry and after expiry: a fresh day/state gets only the base cap of 2.
  for (const at of [until, until + 60e3]) {
    const dir2 = tmp('holiday-disc-exp-');
    fs.writeFileSync(path.join(dir2, 'claude-accounts.json'), JSON.stringify({ accounts: [{ id: 'default' }], holidayBoost: { until: untilIso, weekMax: 60, fiveHourMax: 50, dailyCap: 4 } }));
    const s2 = createDiscoveryStore({ stateDir: dir2, now: () => at });
    assert.equal((await s2.promotedToday(at)).cap, 2, `at ${new Date(at).toISOString()}`);
    const r = await promoteMany(s2, 3, at);
    assert.deepEqual(r.map((x) => x.ok), [true, true, false]);
    assert.equal(r[2].code, 'DAILY_CAP_REACHED');
    assert.equal(r[2].cap, 2);
    assert.equal(checkDailyCap({ proposals: [{ promotedAt: new Date(at).toISOString() }, { promotedAt: new Date(at).toISOString() }], config: { dailyCap: 2 }, now: at }).ok, false);
  }
});

test('Discovery budget exposes boost state, ranks default first only while active/eligible, and keeps metered excluded', () => {
  const dir = tmp('holiday-budget-');
  fs.writeFileSync(path.join(dir, 'claude-accounts.json'), JSON.stringify({ accounts: [{ id: 'default' }], reserveForOwner: ['default'], holidayBoost: BOOST }));
  writeRate(dir, 'default', { five: 25, week: 40 });
  const config = { capPct: 15, dailyCap: 2 };
  const view = budgetView({ config, quota: quotaFresh(), stateDir: dir, now: NOW, usedPct: 0 });
  assert.equal(view.effectiveDailyCap, 4);
  assert.equal(view.holidayBoost.active, true);
  assert.equal(view.holidayBoost.until, UNTIL);
  assert.equal(view.holidayBoost.weekMax, 60);
  assert.equal(view.holidayBoost.fiveHourMax, 50);
  assert.equal(view.holidayBoost.defaultWeekPct, 40);
  assert.equal(view.holidayBoost.defaultFiveHourPct, 25);
  assert.equal(view.holidayBoost.defaultEligible, true);
  assert.equal(view.fillOrder[0].seat, 'claude:default');
  assert.equal(view.fillOrder[0].eligible, true);
  assert.equal(view.nextSeat, 'claude:default');
  assert.deepEqual(view.reservedForOwner, ['claude:default'], 'reserveForOwner stays intact');
  const pick = checkBudget({ config, quota: quotaFresh(), stateDir: dir, now: NOW, estimate: { poolPct: 1, seat: 'claude:default' } });
  assert.equal(pick.ok, true);
  assert.equal(pick.seat, 'claude:default');
  const metered = checkBudget({ config, quota: quotaFresh(), stateDir: dir, now: NOW, estimate: { poolPct: 1, seat: 'anthropic-api:a' } });
  assert.equal(metered.ok, false);
  assert.equal(metered.code, 'BUDGET_EXCEEDED');

  // Guard thresholds: default is listed first but ineligible and never selected; normal order takes over.
  for (const [five, week, why] of [[50, 10, '5h at guard'], [10, 60, 'week at guard']]) {
    writeRate(dir, 'default', { five, week });
    const gv = budgetView({ config, quota: quotaFresh(), stateDir: dir, now: NOW, usedPct: 0 });
    assert.equal(gv.holidayBoost.defaultEligible, false, why);
    assert.equal(gv.fillOrder[0].seat, 'claude:default');
    assert.equal(gv.fillOrder[0].eligible, false);
    assert.equal(gv.fillOrder.filter((s) => s.seat === 'claude:default').length, 1, 'no duplicate default row');
    assert.equal(gv.nextSeat, 'minimax');
    const gp = checkBudget({ config, quota: quotaFresh(), stateDir: dir, now: NOW, estimate: { poolPct: 1 } });
    assert.equal(gp.ok, true);
    assert.equal(gp.seat, 'minimax');
    const req = checkBudget({ config, quota: quotaFresh(), stateDir: dir, now: NOW, estimate: { poolPct: 1, seat: 'claude:default' } });
    assert.equal(req.ok, false);
  }

  // A persisted active exhaustion mark blocks default even when the rate file still shows fresh low usage.
  writeRate(dir, 'default', { five: 10, week: 10 });
  fs.writeFileSync(path.join(dir, 'claude-accounts.json'), JSON.stringify({
    accounts: [{ id: 'default' }], reserveForOwner: ['default'], holidayBoost: BOOST,
    marks: { default: { until: NOW + 3600000, at: NOW, reason: 'limit' } },
  }));
  const marked = budgetView({ config, quota: quotaFresh(), stateDir: dir, now: NOW, usedPct: 0 });
  assert.equal(marked.holidayBoost.defaultEligible, false);
  assert.equal(marked.nextSeat, 'minimax');
  fs.writeFileSync(path.join(dir, 'claude-accounts.json'), JSON.stringify({ accounts: [{ id: 'default' }], reserveForOwner: ['default'], holidayBoost: BOOST }));

  // Missing or stale reading fails closed.
  fs.rmSync(rateFile(dir, 'default'), { force: true });
  let mv = budgetView({ config, quota: quotaFresh(), stateDir: dir, now: NOW, usedPct: 0 });
  assert.equal(mv.holidayBoost.defaultEligible, false);
  assert.equal(mv.nextSeat, 'minimax');
  writeRate(dir, 'default', { five: 10, week: 10, at: NOW - HOLIDAY_BOOST_FRESH_MS });
  mv = budgetView({ config, quota: quotaFresh(), stateDir: dir, now: NOW, usedPct: 0 });
  assert.equal(mv.holidayBoost.defaultEligible, false);

  // Expired: normal fill order without default, exactly as before the boost.
  writeRate(dir, 'default', { five: 10, week: 10, at: NOW });
  const untilMs = Date.parse(UNTIL);
  for (const at of [untilMs, untilMs + 1]) {
    const ev = budgetView({ config, quota: quotaFresh(), stateDir: dir, now: at, usedPct: 0 });
    assert.equal(ev.holidayBoost.active, false);
    assert.equal(ev.holidayBoost.defaultEligible, false);
    assert.equal(ev.effectiveDailyCap, 2);
    assert.deepEqual(ev.fillOrder.map((s) => s.seat), [...FILL_ORDER]);
    assert.equal(ev.fillOrder.some((s) => s.seat === 'claude:default'), false);
  }
  // simple unit: refreshingSeats with explicit holiday object
  const explicit = refreshingSeats({ config, quota: quotaFresh(), stateDir: dir, now: Date.parse(UNTIL), holidayBoost: BOOST });
  assert.deepEqual(explicit.map((s) => s.seat), [...FILL_ORDER]);
});

test('Claude accounts settings: holidayBoost validates, persists across reload, partial updates preserve settings and reserveForOwner', async () => {
  const { dir, home, file, m } = accountRig({ boost: null });
  await m.refresh();
  let v = await m.set({ reserveForOwner: ['default'], holidayBoost: BOOST });
  assert.deepEqual(v.holidayBoost.until, UNTIL);
  assert.equal(v.holidayBoost.weekMax, 60);
  assert.equal(v.holidayBoost.fiveHourMax, 50);
  assert.equal(v.holidayBoost.dailyCap, 4);
  assert.deepEqual(v.reserveForOwner, ['default']);
  let saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.holidayBoost, BOOST);
  assert.deepEqual(saved.reserveForOwner, ['default']);

  // Partial update: unrelated setting changes keep holidayBoost and reserveForOwner.
  await m.set({ autoSwapSessions: false });
  saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.holidayBoost, BOOST);
  assert.deepEqual(saved.reserveForOwner, ['default']);
  assert.equal(saved.autoSwapSessions, false);
  // Partial update of holidayBoost: reserveForOwner stays intact.
  const boost2 = { until: '2027-01-02T10:00:00Z', weekMax: 55, fiveHourMax: 45 };
  await m.set({ holidayBoost: boost2 });
  saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.holidayBoost, boost2);
  assert.deepEqual(saved.reserveForOwner, ['default']);
  // Invalid holidayBoost rejected and leaves the stored one untouched.
  await assert.rejects(m.set({ holidayBoost: { until: UNTIL, weekMax: 60, fiveHourMax: 50, dailyCap: 9 } }), (e) => e.status === 400);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).holidayBoost, boost2);
  // Clear explicitly.
  await m.set({ holidayBoost: null, reserveForOwner: ['default'] });
  saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal('holidayBoost' in saved, false);
  assert.deepEqual(saved.reserveForOwner, ['default']);

  // Restart: a new store instance reads the persisted boost and exposes effective state in view().
  await m.set({ holidayBoost: BOOST });
  writeRate(dir, 'default', { five: 25, week: 40 });
  const m2 = createClaudeAccounts({ file, stateDir: dir, home, now: () => NOW });
  await m2.refresh();
  const view = m2.view();
  assert.equal(view.holidayBoost.active, true);
  assert.equal(view.holidayBoost.until, UNTIL);
  assert.equal(view.holidayBoost.weekMax, 60);
  assert.equal(view.holidayBoost.fiveHourMax, 50);
  assert.equal(view.holidayBoost.defaultEligible, true);
  assert.equal(view.holidayBoost.defaultWeekPct, 40);
  assert.equal(view.holidayBoost.defaultFiveHourPct, 25);
  assert.deepEqual(view.reserveForOwner, ['default']);
});

test('routing: non-owner gets default first while active/eligible, skips it at guards/stale/expiry; owner unchanged', async () => {
  // Active + eligible: default ranks first for background callers (usableAccounts, activeAccount, nextFor, pickAccount).
  let r = accountRig({ boost: BOOST, active: 'team1', rates: { default: { five: 20, week: 30 } } });
  await r.m.refresh();
  assert.deepEqual(usableAccounts(r.dir, { home: r.home, now: () => NOW }).map((a) => a.id), ['default', 'team1', 'team2']);
  assert.equal(accountsHealth(r.dir, { home: r.home, now: () => NOW }).usable[0].id, 'default');
  assert.equal(activeAccount(r.dir, { home: r.home, now: () => NOW }), null, 'default account means no config dir export');
  assert.equal(r.m.nextFor('team1', { owner: false }), 'default');
  const cfg = normalize(JSON.parse(fs.readFileSync(r.file, 'utf8')), r.home);
  const states = Object.fromEntries(r.accounts.map((a) => [a.id, { exhausted: false, reset: null }]));
  const hol = holidayAccountDecision(cfg, { stateDir: r.dir, now: NOW });
  assert.equal(hol.defaultEligible, true);
  assert.equal(pickAccount(cfg, states, { owner: false, now: NOW, stateDir: r.dir }), 'default');
  assert.equal(nonOwnerAccountAllowed('default', cfg, hol), true);

  // Guard week >= 60, 5h >= 50, missing reading, stale reading: default excluded; normal order (team1 active) remains.
  for (const [name, write] of [
    ['week guard', () => writeRate(r.dir, 'default', { five: 10, week: 60 })],
    ['5h guard', () => writeRate(r.dir, 'default', { five: 50, week: 10 })],
    ['missing', () => fs.rmSync(rateFile(r.dir, 'default'), { force: true })],
    ['stale', () => writeRate(r.dir, 'default', { five: 10, week: 10, at: NOW - HOLIDAY_BOOST_FRESH_MS })],
  ]) {
    write();
    await r.m.refresh();
    const usable = usableAccounts(r.dir, { home: r.home, now: () => NOW }).map((a) => a.id);
    assert.equal(usable.includes('default'), false, `${name}: default never offered`);
    assert.deepEqual(usable, ['team1', 'team2'], name);
    assert.equal(activeAccount(r.dir, { home: r.home, now: () => NOW })?.id, 'team1', `${name}: normal order remains`);
    assert.equal(r.m.nextFor('team1', { owner: false }), 'team2', `${name}: excludes stopped team1, never default`);
    const hol2 = holidayAccountDecision(cfg, { stateDir: r.dir, now: NOW });
    assert.equal(hol2.defaultEligible, false, name);
    assert.equal(nonOwnerAccountAllowed('default', cfg, hol2), false, name);
    assert.notEqual(pickAccount(cfg, states, { owner: false, now: NOW, stateDir: r.dir }), 'default', name);
  }
  // Owner callers are unaffected by the boost guard: owner still sees/uses default.
  const ownerCfg = { ...cfg, auto: true, active: 'team1', reserveForOwner: ['default'], holidayBoost: { ...BOOST, weekMax: 1, fiveHourMax: 1 } };
  assert.equal(usableAccounts(r.dir, { home: r.home, now: () => NOW, owner: true }).map((a) => a.id)[0], 'default');
  assert.equal(pickAccount(ownerCfg, states, { owner: true, now: NOW }), 'default');

  // Expired: back to the pre-boost behaviour (default reserved), independent of usage.
  const untilMs = Date.parse(UNTIL);
  let rexp = accountRig({ boost: BOOST, active: 'default', rates: { default: { five: 10, week: 10, at: NOW } } });
  const mExp = createClaudeAccounts({ file: rexp.file, stateDir: rexp.dir, home: rexp.home, now: () => untilMs });
  await mExp.refresh();
  assert.deepEqual(usableAccounts(rexp.dir, { home: rexp.home, now: () => untilMs }).map((a) => a.id), ['team1', 'team2']);
  assert.equal(activeAccount(rexp.dir, { home: rexp.home, now: () => untilMs })?.id, 'team1');
  assert.equal(mExp.nextFor('team1', { owner: false }), 'team2');
  const cfgExp = normalize(JSON.parse(fs.readFileSync(rexp.file, 'utf8')), rexp.home);
  const holExp = holidayAccountDecision(cfgExp, { stateDir: rexp.dir, now: untilMs });
  assert.equal(holExp.active, false);
  assert.equal(nonOwnerAccountAllowed('default', cfgExp, holExp), false);
});

test('auto-swap rotation and manager rotation: default first under active boost, skipped at guard/ineligible, owner untouched', async () => {
  const states = () => Object.fromEntries(['default', 'team1', 'team2'].map((id) => [id, { exhausted: false, reset: null }]));
  const makeRotationAccounts = (holiday) => ({
    markExhausted: async () => {}, clearMark: async () => {}, refresh: async () => {},
    byId: (id) => ({ label: id }),
    config: () => ({ reserveForOwner: ['default'] }),
    view: () => ({ autoSwapSessions: true, holidayBoost: holiday, accounts: [
      { id: 'team1', label: 'team1', exhausted: true },
      { id: 'default', label: 'default', exhausted: false },
      { id: 'team2', label: 'team2', exhausted: false },
    ] }),
  });
  const holiday = (eligible, active = true) => ({ active, defaultEligible: eligible, reason: eligible ? null : 'guard' });
  const runRotation = async (hol, isOwner = false) => {
    const swaps = [];
    const rot = createClaudeRotation({
      accounts: makeRotationAccounts(hol), now: () => NOW, isOwner: () => isOwner,
      swap: async (_name, to) => { swaps.push(to); }, sendContinue: async () => {}, schedule: () => {},
    });
    const out = await rot.tick('sess', { agent: 'claude', claudeAccount: 'team1' }, { limitStop: true, lines: [] });
    return { out, swaps };
  };
  let x = await runRotation(holiday(true));
  assert.equal(x.out.to, 'default');
  assert.deepEqual(x.swaps, ['default']);
  x = await runRotation(holiday(false));
  assert.equal(x.out.to, 'team2', 'active guard: default skipped, normal fallback team2');
  assert.deepEqual(x.swaps, ['team2']);
  x = await runRotation(holiday(false, false));
  assert.equal(x.out.to, 'team2', 'expired: reserve applies again');
  x = await runRotation(holiday(false), true);
  assert.equal(x.out.to, 'default', 'owner session unchanged: can still swap to default');

  // Manager rotation (background): active+eligible picks default, ineligible skips to team2.
  const makeManagerAccounts = (hol) => {
    const accts = [{ id: 'default', label: 'Default' }, { id: 'team1', label: 'team1' }, { id: 'team2', label: 'team2' }];
    return {
      markExhausted: async () => {}, refresh: async () => {},
      view: () => ({ autoSwapSessions: true, reserveForOwner: ['default'], holidayBoost: hol,
        accounts: accts.map((a) => ({ ...a, exhausted: a.id === 'team1', why: a.id === 'team1' ? 'limit' : null })) }),
    };
  };
  const runManager = async (hol) => {
    const envs = [];
    const mr = createManagerRotation({
      accounts: makeManagerAccounts(hol), now: () => NOW,
      restart: async (_session, env) => { envs.push(env); return { code: 0, reason: 'ok' }; },
      alert: async () => {}, record: async () => {}, loggedIn: () => true,
    });
    const out = await mr.tick('manager', { state: 'idle', claudeAccount: 'team1' }, { limitStop: true });
    await out.job;
    return envs[0]?.MANAGER_FRESH_ACCOUNT;
  };
  assert.equal(await runManager(holiday(true)), 'default');
  assert.equal(await runManager(holiday(false)), 'team2');
});

test('cbsession lookup: default first while active/eligible, skipped at guard/stale/expiry; owner unchanged', () => {
  const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'cbsession');
  const home = tmp('holiday-cbs-');
  const work = path.join(home, 'work'); fs.mkdirSync(work);
  const state = path.join(home, 'state'); fs.mkdirSync(state, { recursive: true });
  const accounts = [{ id: 'default', label: 'Default' }];
  for (const id of ['team1', 'team2']) {
    const d = path.join(home, '.claude-accounts', id); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, '.credentials.json'), '{}');
    accounts.push({ id, label: id, configDir: d });
  }
  const file = path.join(state, 'claude-accounts.json');
  const run = (name, extra = {}) => { const pathFile = path.join(home, 'handovers', `${name}.launch.sh`);
    const r = spawnSync('bash', [SCRIPT, '-x', '-d', work, '-t', 'x', '-n', name, '--local', '--local-reason', 'test'], { encoding: 'utf8',
      env: { CBSESSION_LEGACY_PROVIDER: '1', PATH: process.env.PATH, HOME: home, GHOSTY_STATE_DIR: state, CBSESSION_BY: 'bot:discovery', ...extra } });
    return { ...r, launch: fs.existsSync(pathFile) ? fs.readFileSync(pathFile, 'utf8') : null };
  };
  const writeCfg = (extra) => fs.writeFileSync(file, JSON.stringify({ auto: true, active: 'team1', accounts, marks: {}, reserveForOwner: ['default'], ...extra }));
  const writeDefaultRate = ({ five = 20, week = 30, at = Date.now(), resets5 = (Date.now() + 3600e3) / 1000, resetsW = (Date.now() + 7 * DAY) / 1000 } = {}) =>
    fs.writeFileSync(rateFile(state, 'default'), JSON.stringify({ at, rate_limits: { five_hour: { used_percentage: five, resets_at: resets5 }, seven_day: { used_percentage: week, resets_at: resetsW } } }));

  // Active + eligible: default ranks first even though active is team1 (no export means default account).
  writeCfg({ holidayBoost: ACTIVE_BOOST }); writeDefaultRate();
  let r = run('cb-boost');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.launch.includes('CLAUDE_CONFIG_DIR'), 'default account: no config dir export');
  assert.ok(!r.launch.includes('GHOSTY_CLAUDE_ACCOUNT'), 'default account: no account env');

  // Guards and fail-closed: default skipped, active team1 is allowed and used; active default falls to team1.
  for (const [name, setup] of [
    ['week', () => writeDefaultRate({ five: 10, week: 60 })],
    ['5h', () => writeDefaultRate({ five: 50, week: 10 })],
    ['missing', () => fs.rmSync(rateFile(state, 'default'), { force: true })],
    ['stale', () => writeDefaultRate({ five: 10, week: 10, at: Date.now() - HOLIDAY_BOOST_FRESH_MS - 1000 })],
    ['expired', () => { writeCfg({ holidayBoost: EXPIRED_BOOST, active: 'default' }); writeDefaultRate(); }],
  ]) {
    if (name !== 'expired') { writeCfg({ holidayBoost: ACTIVE_BOOST, active: name === 'week' || name === '5h' || name === 'stale' ? 'default' : 'default' }); }
    setup();
    r = run(`cb-${name}`);
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    assert.match(r.launch, /export GHOSTY_CLAUDE_ACCOUNT=team1\n/, `${name}: falls back to team1, never default`);
  }
  // Owner keeps using the active default regardless of boost guards.
  writeCfg({ holidayBoost: ACTIVE_BOOST, active: 'default' }); writeDefaultRate({ five: 90, week: 90 });
  r = run('cb-owner', { CBSESSION_BY: 'owner' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.launch.includes('CLAUDE_CONFIG_DIR'));
});
