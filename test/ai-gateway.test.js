// Prepaid Vercel AI Gateway seat with two pools (Token Pass + credit balance): credit parsing, per-pool eligibility,
// pool routing (pass first, Sonnet on balance for complex/fallback), reader cache, key file rules, Discovery fill order
// and owner reservation. Synthetic data and temp state only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import {
  AI_GATEWAY_BASE_URL, AI_GATEWAY_MODEL, AI_GATEWAY_PASS_MODEL, AI_GATEWAY_MIN_REMAINING, AI_GATEWAY_STALE_MS, AI_GATEWAY_CREDIT_TTL_MS,
  parseGatewayCredits, gatewayOverage, aiGatewayStatus, gatewayRoute, createAiGatewayCreditReader, gatewayKeyFile, gatewayKeyPresent, readGatewayKey,
} from '../ai-gateway.js';
import { budgetView, checkBudget, refreshingSeats, FILL_ORDER, RESERVED_FOR_OWNER, isReservedSeat } from '../discovery-budget.js';

const NOW = Date.parse('2026-12-29T12:00:00Z');
const RESET = '2027-01-29T08:00:00.000Z';
const SYNTHETIC_KEY = 'synthetic-gateway-key-value-0001';

const sampleCredits = (over = {}, passOver = {}) => ({
  balance: '5',
  token_pass: { granted: '5', remaining: '5', resets_at: RESET, window: { limit: '1', used: '0' }, ...passOver },
  total_used: '0',
  ...over,
});

const reading = (over = {}) => ({ configured: true, ok: true, at: NOW, ...parseGatewayCredits(sampleCredits()), ...over });

function quotaFresh() {
  return {
    at: NOW,
    plans: [
      { plan: 'minimax', at: NOW, stale: false, windows: [{ name: '5h', usedPercent: 12 }] },
      { plan: 'codex', at: NOW, stale: false, windows: [{ name: 'week', usedPercent: 8 }] },
      { plan: 'opencode', at: NOW, stale: false, windows: [{ name: 'month', usedPercent: 40 }] },
    ],
  };
}

test('credits parse from the token pass (granted, remaining, reset time, 5-hour window)', () => {
  const c = parseGatewayCredits(sampleCredits({}, { window: { limit: '1', used: '0.25', resets_at: '2026-12-29T15:00:00.000Z' } }));
  assert.equal(c.granted, 5);
  assert.equal(c.remaining, 5);
  assert.equal(c.resetsAt, RESET);
  assert.equal(c.resetsMs, Date.parse(RESET));
  assert.equal(c.balance, 5);
  assert.equal(c.totalUsed, 0);
  assert.equal(c.overage, null);
  assert.equal(c.window.limit, 1);
  assert.equal(c.window.used, 0.25);
  assert.equal(c.window.resetsAt, '2026-12-29T15:00:00.000Z');
  assert.throws(() => parseGatewayCredits({}), /token pass/);
  assert.throws(() => parseGatewayCredits({ token_pass: { granted: 'x', remaining: '1', resets_at: RESET } }), /invalid pass amounts/);
  assert.throws(() => parseGatewayCredits({ token_pass: { granted: '1', remaining: '1', resets_at: 'not-a-date' } }), /reset time/);
});

test('pools are tracked separately: pass (deepseek/deepseek-v4.1-flash) and balance (Sonnet 5.6)', () => {
  assert.equal(AI_GATEWAY_PASS_MODEL, 'deepseek/deepseek-v4.1-flash');
  assert.equal(AI_GATEWAY_MODEL, 'anthropic/claude-sonnet-5.6');
  assert.equal(AI_GATEWAY_BASE_URL, 'https://ai-gateway.vercel.sh/claude-code');
  const row = aiGatewayStatus(reading(), { now: NOW });
  assert.equal(row.seat, 'ai-gateway');
  assert.equal(row.kind, 'prepaid');
  assert.equal(row.eligible, true);
  assert.equal(row.fresh, true);
  assert.equal(row.remaining, 10, 'top-level remaining is pass + balance');
  assert.equal(row.granted, 10, 'top-level granted is both pools (2 * granted)');
  assert.equal(row.resetsAt, RESET);
  assert.equal(row.why, null);
  assert.equal(row.pool, 'pass');
  assert.equal(row.model, AI_GATEWAY_PASS_MODEL);
  assert.equal(row.pools.pass.eligible, true);
  assert.equal(row.pools.pass.remaining, 5);
  assert.equal(row.pools.pass.granted, 5);
  assert.equal(row.pools.pass.margin, AI_GATEWAY_MIN_REMAINING);
  assert.equal(row.pools.pass.model, AI_GATEWAY_PASS_MODEL);
  assert.equal(row.pools.pass.why, null);
  assert.equal(row.pools.balance.eligible, true);
  assert.equal(row.pools.balance.remaining, 5);
  assert.equal(row.pools.balance.granted, 5);
  assert.equal(row.pools.balance.margin, AI_GATEWAY_MIN_REMAINING);
  assert.equal(row.pools.balance.model, AI_GATEWAY_MODEL);
  assert.equal(row.pools.balance.why, null);
  assert.equal(aiGatewayStatus({ configured: false }, { now: NOW }), null, 'no gateway configured: no row');
});

test('each pool has its own 0.25 safety margin and hard stop; the seat stays eligible while either pool can serve', () => {
  // Balance drawn down below its margin (Sonnet run) while the Token Pass still has 5: the seat stays eligible via pass.
  const lowBalance = aiGatewayStatus(reading(parseGatewayCredits(sampleCredits({ balance: '0.1', total_used: '4.9' }, { remaining: '5' }))), { now: NOW });
  assert.equal(lowBalance.eligible, true);
  assert.equal(lowBalance.pool, 'pass');
  assert.equal(lowBalance.pools.balance.eligible, false);
  assert.match(lowBalance.pools.balance.why, /safety margin/);
  assert.equal(lowBalance.pools.pass.eligible, true);
  assert.equal(lowBalance.pools.pass.remaining, 5);

  // Token Pass at/below its margin (<= 0.25) while the balance still has 5: the seat stays eligible via balance.
  for (const rem of ['0.25', '0.1', '0']) {
    const lowPass = aiGatewayStatus(reading(parseGatewayCredits(sampleCredits({ balance: '5', total_used: '0' }, { remaining: rem }))), { now: NOW });
    assert.equal(lowPass.eligible, true, `pass ${rem}: seat falls back to balance`);
    assert.equal(lowPass.pool, 'balance');
    assert.equal(lowPass.model, AI_GATEWAY_MODEL);
    assert.equal(lowPass.pools.pass.eligible, false, `pass ${rem} is not strictly above the margin`);
    assert.match(lowPass.pools.pass.why, /safety margin/);
    assert.equal(lowPass.pools.balance.eligible, true);
  }
  const justAbove = aiGatewayStatus(reading(parseGatewayCredits(sampleCredits({ balance: '5', total_used: '0' }, { remaining: '0.26' }))), { now: NOW });
  assert.equal(justAbove.pools.pass.eligible, true, 'pass above 0.25 serves first');
  assert.equal(justAbove.pool, 'pass');

  // Both pools at/below the margin: the seat is excluded and why names both pools.
  for (const [bal, rem] of [['0.25', '0.25'], ['0.1', '0.2'], ['0', '0']]) {
    const both = aiGatewayStatus(reading(parseGatewayCredits(sampleCredits({ balance: bal, total_used: String(5 - Number(bal)) }, { remaining: rem }))), { now: NOW });
    assert.equal(both.eligible, false, `balance ${bal} pass ${rem}`);
    assert.equal(both.pools.pass.eligible, false);
    assert.equal(both.pools.balance.eligible, false);
    assert.match(both.why, /safety margin/);
    assert.match(both.pools.pass.why, /safety margin/);
    assert.match(both.pools.balance.why, /safety margin/);
  }

  const missingBalance = reading(parseGatewayCredits(sampleCredits({ balance: null }, { remaining: '0.1' })));
  const missRow = aiGatewayStatus(missingBalance, { now: NOW });
  assert.equal(missRow.eligible, false);
  assert.match(missRow.pools.balance.why, /balance/);
  assert.equal(missRow.pools.pass.eligible, false);
});

test('pass 5-hour window exhaustion and expiry at token_pass.resets_at block the pass pool only', () => {
  const winEx = reading(parseGatewayCredits(sampleCredits({}, { window: { limit: '1', used: '1', resets_at: '2026-12-29T15:00:00.000Z' } })));
  const row = aiGatewayStatus(winEx, { now: NOW });
  assert.equal(row.pools.pass.eligible, false);
  assert.equal(row.pools.pass.window.exhausted, true);
  assert.match(row.pools.pass.why, /5-hour window exhausted/);
  assert.equal(row.pools.balance.eligible, true, 'balance still serves');
  assert.equal(row.eligible, true);
  assert.equal(row.pool, 'balance');

  // Window exhausted and balance below margin: the seat is excluded, why carries the window reason.
  const winExLowBal = reading(parseGatewayCredits(sampleCredits({ balance: '0.1', total_used: '4.9' }, { window: { limit: '1', used: '1' } })));
  const lowRow = aiGatewayStatus(winExLowBal, { now: NOW });
  assert.equal(lowRow.eligible, false);
  assert.match(lowRow.why, /window exhausted/);

  // A window whose reset time has passed is fresh again (not exhausted).
  const winReset = reading(parseGatewayCredits(sampleCredits({}, { window: { limit: '1', used: '1', resets_at: '2026-12-29T11:00:00.000Z' } })));
  const resetRow = aiGatewayStatus(winReset, { now: NOW });
  assert.equal(resetRow.pools.pass.eligible, true);
  assert.equal(resetRow.pools.pass.window.exhausted, false);

  // Pass expired at token_pass.resets_at: the pass pool stops, the balance pool still serves the run.
  const expired = reading(parseGatewayCredits(sampleCredits({}, { resets_at: '2026-12-29T11:59:59.000Z' })));
  const expRow = aiGatewayStatus(expired, { now: NOW });
  assert.equal(expRow.pools.pass.eligible, false);
  assert.match(expRow.pools.pass.why, /expired/);
  assert.equal(expRow.pools.balance.eligible, true);
  assert.equal(expRow.eligible, true);
  assert.equal(expRow.pool, 'balance');
  assert.equal(expRow.resetsAt, '2026-12-29T11:59:59.000Z');
});

test('Token Pass spend can push total_used past the granted amount without excluding the seat', () => {
  // During a pass-only run total_used rises while the balance is untouched: total_used is not an overage signal.
  const passSpent = reading(parseGatewayCredits(sampleCredits({ balance: '5', total_used: '6' }, { remaining: '2' })));
  assert.equal(passSpent.totalUsed, 6);
  assert.equal(gatewayOverage(passSpent), null);
  const row = aiGatewayStatus(passSpent, { now: NOW });
  assert.equal(row.eligible, true);
  assert.equal(row.pool, 'pass');
  assert.equal(row.pools.pass.eligible, true);
  assert.equal(row.pools.balance.eligible, true);
  assert.equal(row.remaining, 7, 'pass 2 + balance 5');
  assert.equal(row.granted, 10);

  // Even far past the granted amount on the pass alone: balance spend is zero, so the seat stays eligible.
  const passSpentMore = reading(parseGatewayCredits(sampleCredits({ balance: '5', total_used: '25' }, { remaining: '1' })));
  assert.equal(gatewayOverage(passSpentMore), null);
  assert.equal(aiGatewayStatus(passSpentMore, { now: NOW }).eligible, true);
});

test('overage / pay-as-you-go signals hard-exclude both pools even with remaining credit', () => {
  // Real balance overage: balance spend (granted - balance) exceeds the prepaid balance credit.
  const negBalance = reading(parseGatewayCredits(sampleCredits({ balance: '-0.5', total_used: '5.5' }, { remaining: '2' })));
  assert.match(gatewayOverage(negBalance), /balance spend exceeds the prepaid balance credit/);
  const negRow = aiGatewayStatus(negBalance, { now: NOW });
  assert.equal(negRow.eligible, false);
  assert.equal(negRow.pools.pass.eligible, false);
  assert.equal(negRow.pools.balance.eligible, false);
  assert.match(negRow.why, /pay-as-you-go/);
  assert.match(negRow.why, /negative/);

  // Balance just below zero is overage even with pass credit still available.
  const overUsed = reading(parseGatewayCredits(sampleCredits({ balance: '-0.01', total_used: '5.01' }, { remaining: '4' })));
  assert.equal(aiGatewayStatus(overUsed, { now: NOW }).eligible, false);
  assert.match(aiGatewayStatus(overUsed, { now: NOW }).why, /pay-as-you-go/);

  // Negative balance without a granted reading is still excluded.
  const bareNeg = aiGatewayStatus({ configured: true, ok: true, at: NOW, balance: -1, remaining: 4, resetsAt: RESET }, { now: NOW });
  assert.equal(bareNeg.eligible, false);
  assert.match(bareNeg.why, /negative/);

  const flagged = reading(parseGatewayCredits(sampleCredits({ pay_as_you_go: true })));
  assert.equal(aiGatewayStatus(flagged, { now: NOW }).eligible, false, 'explicit pay-as-you-go flag');

  const flagNested = reading(parseGatewayCredits(sampleCredits({}, { overage: true })));
  assert.equal(aiGatewayStatus(flagNested, { now: NOW }).eligible, false);
});

test('failed and stale reads exclude the seat; cache is five minutes', async () => {
  const failed = aiGatewayStatus({ configured: true, ok: false, at: null, error: 'credit read failed (HTTP 503)' }, { now: NOW });
  assert.equal(failed.eligible, false);
  assert.equal(failed.fresh, false);
  assert.equal(failed.pools.pass.eligible, false);
  assert.equal(failed.pools.balance.eligible, false);
  assert.match(failed.why, /HTTP 503/);

  const stale = aiGatewayStatus(reading(), { now: NOW + AI_GATEWAY_STALE_MS + 1000 });
  assert.equal(stale.eligible, false);
  assert.equal(stale.fresh, false);
  assert.equal(stale.pools.pass.eligible, false);
  assert.equal(stale.pools.balance.eligible, false);
  assert.match(stale.why, /older than 15 min/);
  assert.equal(stale.remaining, 10, 'a stale row still shows the last combined reading (pass + balance)');

  const fresh = aiGatewayStatus(reading(), { now: NOW + AI_GATEWAY_STALE_MS - 1000 });
  assert.equal(fresh.eligible, true);

  // Reader with a temp key file and a mocked fetch: no network, no key in the reading.
  const stateDir = tmp('ai-gw-reader-');
  mkdirSync(join(stateDir, 'secrets'), { recursive: true });
  const keyFile = gatewayKeyFile({ stateDir });
  writeFileSync(keyFile, `AI_GATEWAY_API_KEY=${SYNTHETIC_KEY}\n`, { mode: 0o600 });
  assert.equal(gatewayKeyPresent({ stateDir }), true);
  assert.equal(AI_GATEWAY_CREDIT_TTL_MS, 5 * 60e3);
  let t = NOW;
  let calls = 0;
  let seenAuth = '';
  let failNext = false;
  const reader = createAiGatewayCreditReader({
    stateDir,
    now: () => t,
    fetchImpl: async (url, opts) => {
      calls += 1;
      assert.equal(url, 'https://ai-gateway.vercel.sh/v1/credits');
      seenAuth = opts.headers.authorization;
      if (failNext) return { ok: false, status: 503 };
      return { ok: true, status: 200, json: async () => sampleCredits() };
    },
  });
  const first = await reader.read();
  assert.equal(first.ok, true);
  assert.equal(first.remaining, 5);
  assert.equal(calls, 1);
  assert.equal(seenAuth, `Bearer ${SYNTHETIC_KEY}`);
  assert.equal(JSON.stringify(first).includes(SYNTHETIC_KEY), false, 'the key never appears in a reading');
  assert.equal(aiGatewayStatus(first, { now: t }).eligible, true);

  t += 60e3;
  const cached = await reader.read();
  assert.equal(calls, 1, 'a second read inside the cache TTL does not fetch');
  assert.equal(cached.remaining, 5);

  t += AI_GATEWAY_CREDIT_TTL_MS - 60e3 - 1000;
  await reader.read();
  assert.equal(calls, 1, 'still inside the five minute window just before the boundary');

  t += 1001;
  await reader.read();
  assert.equal(calls, 2, 'the reading refreshes after the cache expires');

  failNext = true;
  t += AI_GATEWAY_CREDIT_TTL_MS;
  const failedRead = await reader.read();
  assert.equal(failedRead.ok, false);
  assert.match(failedRead.error, /HTTP 503/);
  assert.equal(JSON.stringify(failedRead).includes(SYNTHETIC_KEY), false);
  assert.equal(aiGatewayStatus(failedRead, { now: t }).eligible, false);
});

test('reader is unconfigured without a key file and never calls fetch', async () => {
  const stateDir = tmp('ai-gw-nokey-');
  let calls = 0;
  const reader = createAiGatewayCreditReader({ stateDir, now: () => NOW, env: {}, fetchImpl: async () => { calls += 1; return { ok: true }; } });
  const r = await reader.read();
  assert.equal(r.configured, false);
  assert.equal(calls, 0);
  assert.equal(aiGatewayStatus(r, { now: NOW }), null);

  // A group/world-readable key file is refused (not private).
  mkdirSync(join(stateDir, 'secrets'), { recursive: true });
  writeFileSync(gatewayKeyFile({ stateDir }), `AI_GATEWAY_API_KEY=${SYNTHETIC_KEY}\n`, { mode: 0o644 });
  assert.equal(gatewayKeyPresent({ stateDir }), false);
  const bad = readGatewayKey({ stateDir, env: {} });
  assert.equal(bad.key, null);
  assert.match(bad.error, /not private/);

  // Env value is used when the service env already loaded it; surrounding quotes are stripped in files.
  assert.equal(readGatewayKey({ stateDir, env: { AI_GATEWAY_API_KEY: 'from-env' } }).key, 'from-env');
  const state2 = tmp('ai-gw-quoted-');
  mkdirSync(join(state2, 'secrets'), { recursive: true });
  writeFileSync(gatewayKeyFile({ stateDir: state2 }), `export AI_GATEWAY_API_KEY="${SYNTHETIC_KEY}"\n`, { mode: 0o600 });
  assert.equal(readGatewayKey({ stateDir: state2, env: {} }).key, SYNTHETIC_KEY);
});

test('gatewayRoute: pass-first default; complex/reviewer or exhausted pass uses Sonnet 5.6 on the balance at medium effort', () => {
  const fresh = reading();
  const def = gatewayRoute({ credit: fresh, now: NOW });
  assert.deepEqual({ ...def }, { ok: true, pool: 'pass', model: AI_GATEWAY_PASS_MODEL, effort: null });
  assert.equal(AI_GATEWAY_PASS_MODEL, 'deepseek/deepseek-v4.1-flash');

  for (const [name, credit] of [
    ['pass at margin', reading(parseGatewayCredits(sampleCredits({}, { remaining: '0.25' })))],
    ['pass below margin', reading(parseGatewayCredits(sampleCredits({}, { remaining: '0.1' })))],
    ['pass expired', reading(parseGatewayCredits(sampleCredits({}, { resets_at: '2026-12-29T11:59:59.000Z' })))],
    ['pass window exhausted', reading(parseGatewayCredits(sampleCredits({}, { window: { limit: '1', used: '1' } })))],
  ]) {
    const route = gatewayRoute({ credit, now: NOW });
    assert.equal(route.ok, true, name);
    assert.equal(route.pool, 'balance', name);
    assert.equal(route.model, AI_GATEWAY_MODEL, name);
    assert.equal(route.effort, 'medium', name);
    assert.equal(route.fallback, true, name);
  }

  // Explicit reviewer/complex flag always takes Sonnet 5.6 on the balance, medium effort, even with pass credit.
  const complex = gatewayRoute({ credit: fresh, now: NOW, complex: true });
  assert.deepEqual({ ...complex }, { ok: true, pool: 'balance', model: AI_GATEWAY_MODEL, effort: 'medium' });
  const explicitSonnet = gatewayRoute({ credit: fresh, now: NOW, model: 'anthropic/claude-sonnet-5.6' });
  assert.equal(explicitSonnet.pool, 'balance');
  assert.equal(explicitSonnet.model, AI_GATEWAY_MODEL);
  assert.equal(explicitSonnet.effort, 'medium');

  // Both pools exhausted: refuses with both reasons.
  const none = gatewayRoute({ credit: reading(parseGatewayCredits(sampleCredits({ balance: '0.1', total_used: '4.9' }, { remaining: '0.1' }))), now: NOW });
  assert.equal(none.ok, false);
  assert.match(none.error, /no usable pool/);
  assert.match(none.error, /pass:/);
  assert.match(none.error, /balance:/);
  // Complex with the balance unavailable is refused too.
  const complexNone = gatewayRoute({ credit: reading(parseGatewayCredits(sampleCredits({ balance: '0.1', total_used: '4.9' }))), now: NOW, complex: true });
  assert.equal(complexNone.ok, false);
  assert.match(complexNone.error, /balance pool unavailable/);

  // Unreadable/failed reading still launches the default pass model (unverified), so dry runs/gateway launches do not hang.
  const failed = gatewayRoute({ credit: { configured: true, ok: false, at: null, error: 'credit read failed' }, now: NOW });
  assert.equal(failed.ok, true);
  assert.equal(failed.pool, 'pass');
  assert.equal(failed.model, AI_GATEWAY_PASS_MODEL);
  assert.equal(failed.unverified, true);
});

test('Discovery ordering: ai-gateway is first and nextSeat while either pool can serve', () => {
  const view = budgetView({ config: {}, quota: quotaFresh(), now: NOW, usedPct: 0, aiGatewayCredit: reading() });
  assert.equal(view.fillOrder[0].seat, 'ai-gateway');
  assert.equal(view.fillOrder[0].kind, 'prepaid');
  assert.equal(view.fillOrder[0].eligible, true);
  assert.equal(view.fillOrder[0].remaining, 10);
  assert.equal(view.fillOrder[0].granted, 10);
  assert.equal(view.fillOrder[0].resetsAt, RESET);
  assert.equal(view.fillOrder[0].why, null);
  assert.equal(view.fillOrder[0].pools.pass.remaining, 5);
  assert.equal(view.fillOrder[0].pools.pass.eligible, true);
  assert.equal(view.fillOrder[0].pools.balance.remaining, 5);
  assert.equal(view.fillOrder[0].pools.balance.eligible, true);
  assert.equal(view.aiGateway.seat, 'ai-gateway');
  assert.equal(view.nextSeat, 'ai-gateway');
  assert.deepEqual(view.fillOrder.slice(1).map((s) => s.seat), [...FILL_ORDER]);

  const pass = checkBudget({ config: {}, quota: quotaFresh(), now: NOW, estimate: { poolPct: 1, usd: 0 }, aiGatewayCredit: reading() });
  assert.equal(pass.ok, true);
  assert.equal(pass.seat, 'ai-gateway');
  assert.equal(pass.seatLabel, 'AI Gateway');
  assert.equal(pass.usd, 0);

  // Pass exhausted but balance usable: seat stays first via its balance pool.
  const viaBalance = budgetView({ config: {}, quota: quotaFresh(), now: NOW, usedPct: 0, aiGatewayCredit: reading(parseGatewayCredits(sampleCredits({}, { remaining: '0' }))) });
  assert.equal(viaBalance.fillOrder[0].eligible, true);
  assert.equal(viaBalance.fillOrder[0].pool, 'balance');
  assert.equal(viaBalance.nextSeat, 'ai-gateway');

  // Balance below margin but pass usable: seat stays first via its pass pool.
  const viaPass = budgetView({ config: {}, quota: quotaFresh(), now: NOW, usedPct: 0, aiGatewayCredit: reading(parseGatewayCredits(sampleCredits({ balance: '0.1', total_used: '4.9' }))) });
  assert.equal(viaPass.fillOrder[0].eligible, true);
  assert.equal(viaPass.fillOrder[0].pool, 'pass');
  assert.equal(viaPass.nextSeat, 'ai-gateway');

  // An explicit ai-gateway request is accepted; it is prepaid, not metered and not reserved.
  const asked = checkBudget({ config: {}, quota: quotaFresh(), now: NOW, estimate: { poolPct: 1, seat: 'ai-gateway', usd: 0 }, aiGatewayCredit: reading() });
  assert.equal(asked.ok, true);
  assert.equal(asked.seat, 'ai-gateway');
});

test('Discovery fallback: both pools excluded (margin, window, overage, stale or failed) keeps the current order', () => {
  const bothLow = reading(parseGatewayCredits(sampleCredits({ balance: '0.1', total_used: '4.9' }, { remaining: '0.1' })));
  const cases = [
    ['exhausted', bothLow],
    ['window+low balance', reading(parseGatewayCredits(sampleCredits({ balance: '0.1', total_used: '4.9' }, { window: { limit: '1', used: '1' } })))],
    ['overage', reading(parseGatewayCredits(sampleCredits({ balance: '-0.5', total_used: '5.5' }, { remaining: '2' })))],
    ['stale', { ...reading(), at: NOW - AI_GATEWAY_STALE_MS - 1 }],
    ['failed', { configured: true, ok: false, at: null, error: 'credit read failed' }],
  ];
  for (const [name, credit] of cases) {
    const view = budgetView({ config: {}, quota: quotaFresh(), now: NOW, usedPct: 0, aiGatewayCredit: credit });
    assert.equal(view.fillOrder[0].seat, 'ai-gateway', `${name}: the seat row stays visible with its reason`);
    assert.equal(view.fillOrder[0].eligible, false, name);
    assert.ok(view.fillOrder[0].why, `${name}: why explains the exclusion`);
    assert.deepEqual(view.fillOrder.slice(1).map((s) => s.seat), [...FILL_ORDER], `${name}: current order unchanged`);
    assert.equal(view.nextSeat, 'minimax', `${name}: falls back to the first normal seat`);
    const pass = checkBudget({ config: {}, quota: quotaFresh(), now: NOW, estimate: { poolPct: 1, usd: 0 }, aiGatewayCredit: credit });
    assert.equal(pass.ok, true, name);
    assert.equal(pass.seat, 'minimax', name);
  }

  // Without a configured gateway (no credit argument / configured:false) the old order is untouched.
  const plain = budgetView({ config: {}, quota: quotaFresh(), now: NOW, usedPct: 0 });
  assert.deepEqual(plain.fillOrder.map((s) => s.seat), [...FILL_ORDER]);
  assert.equal(plain.aiGateway, null);
  assert.equal(plain.nextSeat, 'minimax');
  const unconfigured = budgetView({ config: {}, quota: quotaFresh(), now: NOW, usedPct: 0, aiGatewayCredit: { configured: false } });
  assert.deepEqual(unconfigured.fillOrder.map((s) => s.seat), [...FILL_ORDER]);

  // No eligible seat at all when the gateway is the only one with credit but both pools are ineligible.
  const none = checkBudget({ config: {}, quota: { at: 0, plans: [] }, now: NOW, estimate: { poolPct: 1, usd: 0 }, aiGatewayCredit: bothLow });
  assert.equal(none.ok, false);
  assert.equal(none.code, 'POOL_EXHAUSTED');
  assert.match(none.error, /ai-gateway: /);
  assert.match(none.error, /safety margin/);
});

test('owner reservation is unchanged with the gateway seat present', () => {
  assert.deepEqual([...RESERVED_FOR_OWNER], ['claude:default']);
  assert.equal(isReservedSeat('claude:default'), true);
  assert.equal(isReservedSeat('ai-gateway'), false);
  const view = budgetView({ config: {}, quota: quotaFresh(), now: NOW, usedPct: 0, aiGatewayCredit: reading() });
  assert.deepEqual(view.reservedForOwner, ['claude:default']);
  assert.equal(view.fillOrder.some((s) => s.seat === 'claude:default'), false, 'reserved owner seat is not in the normal fill order');
  const reserved = checkBudget({ config: {}, quota: quotaFresh(), now: NOW, estimate: { poolPct: 1, seat: 'claude:default', usd: 0 }, aiGatewayCredit: reading() });
  assert.equal(reserved.ok, false);
  assert.equal(reserved.code, 'BUDGET_EXCEEDED');
  assert.match(reserved.error, /reserved for the owner/);

  // An active holiday boost still ranks claude:default after an eligible gateway, and the gateway does not change that.
  const holiday = { active: true, defaultEligible: true, fresh: true, weekPct: 10, fiveHourPct: 10, reason: null };
  const onHol = refreshingSeats({ now: NOW, holiday, aiGatewayCredit: reading() });
  assert.deepEqual(onHol.slice(0, 2).map((s) => s.seat), ['ai-gateway', 'claude:default']);
  const offHol = refreshingSeats({ now: NOW, holiday, aiGatewayCredit: reading(parseGatewayCredits(sampleCredits({ balance: '0.1', total_used: '4.9' }, { remaining: '0.1' }))) });
  assert.equal(offHol[0].seat, 'ai-gateway');
  assert.equal(offHol[0].eligible, false);
  assert.deepEqual(offHol.slice(1, 3).map((s) => s.seat), ['claude:default', 'minimax']);
});
