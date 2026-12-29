// Prepaid Vercel AI Gateway seat: credit parsing and eligibility, cache/TTL, key file rules,
// Discovery fill-order integration and owner reservation. Synthetic data and temp state only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import {
  AI_GATEWAY_BASE_URL, AI_GATEWAY_MODEL, AI_GATEWAY_MIN_REMAINING, AI_GATEWAY_STALE_MS, AI_GATEWAY_CREDIT_TTL_MS,
  parseGatewayCredits, gatewayOverage, aiGatewayStatus, createAiGatewayCreditReader, gatewayKeyFile, gatewayKeyPresent, readGatewayKey,
} from '../ai-gateway.js';
import { budgetView, checkBudget, refreshingSeats, FILL_ORDER, RESERVED_FOR_OWNER, isReservedSeat } from '../discovery-budget.js';

const NOW = Date.parse('2026-12-29T12:00:00Z');
const RESET = '2027-01-29T08:00:00.000Z';
const SYNTHETIC_KEY = 'synthetic-gateway-key-value-0001';

const sampleCredits = (over = {}, passOver = {}) => ({
  balance: '5',
  token_pass: { granted: '5', remaining: '5', resets_at: RESET, window: { limit: '1' }, ...passOver },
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

test('credits parse from the token pass (granted, remaining, reset time)', () => {
  const c = parseGatewayCredits(sampleCredits());
  assert.equal(c.granted, 5);
  assert.equal(c.remaining, 5);
  assert.equal(c.resetsAt, RESET);
  assert.equal(c.resetsMs, Date.parse(RESET));
  assert.equal(c.balance, 5);
  assert.equal(c.totalUsed, 0);
  assert.equal(c.overage, null);
  assert.throws(() => parseGatewayCredits({}), /token pass/);
  assert.throws(() => parseGatewayCredits({ token_pass: { granted: 'x', remaining: '1', resets_at: RESET } }), /invalid pass amounts/);
  assert.throws(() => parseGatewayCredits({ token_pass: { granted: '1', remaining: '1', resets_at: 'not-a-date' } }), /reset time/);
});

test('eligible while remaining is above 0.25 credit and before the pass expiry', () => {
  const row = aiGatewayStatus(reading(), { now: NOW });
  assert.equal(row.seat, 'ai-gateway');
  assert.equal(row.kind, 'prepaid');
  assert.equal(row.eligible, true);
  assert.equal(row.fresh, true);
  assert.equal(row.remaining, 5);
  assert.equal(row.granted, 5);
  assert.equal(row.resetsAt, RESET);
  assert.equal(row.why, null);
  assert.equal(aiGatewayStatus({ configured: false }, { now: NOW }), null, 'no gateway configured: no row');
});

test('remaining is the AI Gateway credit balance, drawn down even while token_pass.remaining stays high', () => {
  // Live shape after one Sonnet run: token pass untouched (still 5), gateway balance spent down to 4.9057958.
  const live = parseGatewayCredits(sampleCredits({ balance: '4.9057958', total_used: '0.0942042' }));
  assert.equal(live.balance, 4.9057958);
  assert.equal(live.remaining, 5, 'the raw token pass remaining stays available');
  assert.equal(live.totalUsed, 0.0942042);
  const row = aiGatewayStatus(reading(live), { now: NOW });
  assert.equal(row.eligible, true);
  assert.equal(row.remaining, 4.9057958, 'row remaining is the spendable balance');
  assert.equal(row.balance, 4.9057958);
  assert.equal(row.granted, 5, 'granted stays the starting prepaid credit');
  assert.equal(row.passRemaining, 5);
  assert.equal(row.totalUsed, 0.0942042);

  // Balance drawn down below the margin excludes the seat even when token_pass.remaining is still 5.
  const low = reading(parseGatewayCredits(sampleCredits({ balance: '0.1', total_used: '4.9' }, { remaining: '5' })));
  const lowRow = aiGatewayStatus(low, { now: NOW });
  assert.equal(lowRow.eligible, false);
  assert.equal(lowRow.remaining, 0.1);
  assert.equal(lowRow.passRemaining, 5);
  assert.match(lowRow.why, /safety margin/);

  const missingBalance = { ...reading(), balance: null, remaining: 5 };
  const missRow = aiGatewayStatus(missingBalance, { now: NOW });
  assert.equal(missRow.eligible, false);
  assert.match(missRow.why, /balance/);
});

test('exhaustion and expiry exclude the seat with a reason', () => {
  const atMargin = reading(parseGatewayCredits(sampleCredits({ balance: String(AI_GATEWAY_MIN_REMAINING), total_used: String(5 - AI_GATEWAY_MIN_REMAINING) })));
  assert.equal(aiGatewayStatus(atMargin, { now: NOW }).eligible, false, 'the margin must be strictly above');

  const justAbove = reading(parseGatewayCredits(sampleCredits({ balance: '0.26', total_used: '4.74' })));
  assert.equal(aiGatewayStatus(justAbove, { now: NOW }).eligible, true);

  const zero = reading(parseGatewayCredits(sampleCredits({ balance: '0', total_used: '5' })));
  const zeroRow = aiGatewayStatus(zero, { now: NOW });
  assert.equal(zeroRow.eligible, false);
  assert.match(zeroRow.why, /safety margin/);

  const expired = reading(parseGatewayCredits(sampleCredits({}, { resets_at: '2026-12-29T11:59:59.000Z' })));
  const expRow = aiGatewayStatus(expired, { now: NOW });
  assert.equal(expRow.eligible, false);
  assert.match(expRow.why, /expired/);
  assert.equal(expRow.resetsAt, '2026-12-29T11:59:59.000Z');
});

test('overage / pay-as-you-go signals hard-exclude the seat even with remaining credit', () => {
  const usedOver = reading(parseGatewayCredits(sampleCredits({ total_used: '6', balance: '4' }, { remaining: '2' })));
  assert.match(gatewayOverage(usedOver), /exceeds the prepaid credit/);
  const row = aiGatewayStatus(usedOver, { now: NOW });
  assert.equal(row.eligible, false);
  assert.match(row.why, /pay-as-you-go/);

  // Spend past the prepaid credit is excluded even if the balance still looks positive.
  const overUsed = reading(parseGatewayCredits(sampleCredits({ balance: '1', total_used: '5.5' })));
  assert.equal(aiGatewayStatus(overUsed, { now: NOW }).eligible, false);
  assert.match(aiGatewayStatus(overUsed, { now: NOW }).why, /pay-as-you-go/);

  const flagged = reading(parseGatewayCredits(sampleCredits({ pay_as_you_go: true })));
  assert.equal(aiGatewayStatus(flagged, { now: NOW }).eligible, false, 'explicit pay-as-you-go flag');

  const negBalance = reading(parseGatewayCredits(sampleCredits({ balance: '-1' })));
  const negRow = aiGatewayStatus(negBalance, { now: NOW });
  assert.equal(negRow.eligible, false);
  assert.match(negRow.why, /negative/);

  const flagNested = reading(parseGatewayCredits(sampleCredits({}, { overage: true })));
  assert.equal(aiGatewayStatus(flagNested, { now: NOW }).eligible, false);
});

test('failed and stale reads exclude the seat; cache is five minutes', async () => {
  const failed = aiGatewayStatus({ configured: true, ok: false, at: null, error: 'credit read failed (HTTP 503)' }, { now: NOW });
  assert.equal(failed.eligible, false);
  assert.equal(failed.fresh, false);
  assert.match(failed.why, /HTTP 503/);

  const stale = aiGatewayStatus(reading(), { now: NOW + AI_GATEWAY_STALE_MS + 1000 });
  assert.equal(stale.eligible, false);
  assert.equal(stale.fresh, false);
  assert.match(stale.why, /older than 15 min/);
  assert.equal(stale.remaining, 5, 'a stale row still shows the last balance reading');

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

test('Discovery ordering: ai-gateway is first and nextSeat while eligible', () => {
  const view = budgetView({ config: {}, quota: quotaFresh(), now: NOW, usedPct: 0, aiGatewayCredit: reading() });
  assert.equal(view.fillOrder[0].seat, 'ai-gateway');
  assert.equal(view.fillOrder[0].kind, 'prepaid');
  assert.equal(view.fillOrder[0].eligible, true);
  assert.equal(view.fillOrder[0].remaining, 5);
  assert.equal(view.fillOrder[0].granted, 5);
  assert.equal(view.fillOrder[0].resetsAt, RESET);
  assert.equal(view.fillOrder[0].why, null);
  assert.equal(view.nextSeat, 'ai-gateway');
  assert.deepEqual(view.fillOrder.slice(1).map((s) => s.seat), [...FILL_ORDER]);

  const pass = checkBudget({ config: {}, quota: quotaFresh(), now: NOW, estimate: { poolPct: 1, usd: 0 }, aiGatewayCredit: reading() });
  assert.equal(pass.ok, true);
  assert.equal(pass.seat, 'ai-gateway');
  assert.equal(pass.seatLabel, 'AI Gateway');
  assert.equal(pass.usd, 0);

  // An explicit ai-gateway request is accepted; it is prepaid, not metered and not reserved.
  const asked = checkBudget({ config: {}, quota: quotaFresh(), now: NOW, estimate: { poolPct: 1, seat: 'ai-gateway', usd: 0 }, aiGatewayCredit: reading() });
  assert.equal(asked.ok, true);
  assert.equal(asked.seat, 'ai-gateway');
});

test('Discovery fallback: exhausted, expired, overage, stale or failed gateway keeps the current order', () => {
  const cases = [
    ['exhausted', reading(parseGatewayCredits(sampleCredits({ balance: '0.1', total_used: '4.9' }, { remaining: '5' })))],
    ['expired', reading(parseGatewayCredits(sampleCredits({}, { resets_at: '2026-12-01T00:00:00.000Z' })))],
    ['overage', reading(parseGatewayCredits(sampleCredits({ total_used: '6', balance: '4' }, { remaining: '2' })))],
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
  assert.equal(plain.nextSeat, 'minimax');
  const unconfigured = budgetView({ config: {}, quota: quotaFresh(), now: NOW, usedPct: 0, aiGatewayCredit: { configured: false } });
  assert.deepEqual(unconfigured.fillOrder.map((s) => s.seat), [...FILL_ORDER]);

  // No eligible seat at all when the gateway is the only one with credit but it is ineligible.
  const none = checkBudget({ config: {}, quota: { at: 0, plans: [] }, now: NOW, estimate: { poolPct: 1, usd: 0 }, aiGatewayCredit: cases[0][1] });
  assert.equal(none.ok, false);
  assert.equal(none.code, 'POOL_EXHAUSTED');
  assert.match(none.error, /ai-gateway: remaining 0\.1/);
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
  const offHol = refreshingSeats({ now: NOW, holiday, aiGatewayCredit: reading(parseGatewayCredits(sampleCredits({ balance: '0.1', total_used: '4.9' }))) });
  assert.equal(offHol[0].seat, 'ai-gateway');
  assert.equal(offHol[0].eligible, false);
  assert.deepEqual(offHol.slice(1, 3).map((s) => s.seat), ['claude:default', 'minimax']);
  assert.equal(AI_GATEWAY_BASE_URL, 'https://ai-gateway.vercel.sh/claude-code');
  assert.equal(AI_GATEWAY_MODEL, 'anthropic/claude-sonnet-5.6');
});
