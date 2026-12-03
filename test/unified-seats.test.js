import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import {
  SEAT_IDS, normalizeUnified, buildRegistry, validateMove, moveOptions, capabilityTable,
  resolveLaunch, createUnifiedSeats, seatForAccount,
} from '../unified-seats.js';

const NOW = 1_800_000_000_000;
const accounts = [
  { id: 'default', label: 'Default', configDir: null },
  { id: 'team1', label: 'Team 1', configDir: '/h/.c1' },
  { id: 'team2', label: 'Team 2', configDir: '/h/.c2' },
];

function registry(over = {}, opts = {}) {
  const cfg = normalizeUnified(over);
  return buildRegistry({ config: cfg, accounts, login: (a) => a.id !== 'team2' || !!opts.team2Login, credentialPresent: () => !!opts.cred, now: () => NOW });
}
const allEnabled = (extra = {}) => ({
  ...extra,
  seats: {
    'claude:seat-a': { enabled: true }, 'claude:seat-b': { enabled: true }, 'claude:seat-c': { enabled: true },
    'anthropic-api:seat-a': { enabled: true }, 'anthropic-api:seat-b': { enabled: true },
    'minimax:main': { enabled: true }, 'codex:main': { enabled: true }, 'opencode-go:main': { enabled: true },
  },
});

test('default registry carries the eight target seats, feature off, no credential values', () => {
  const r = registry();
  assert.deepEqual(r.seats.map((s) => s.id), SEAT_IDS);
  assert.equal(r.featureEnabled, false);
  assert.equal(r.allowMetered, false);
  assert.equal(r.seats.find((s) => s.id === 'claude:seat-a').available, true);
  assert.equal(r.seats.find((s) => s.id === 'claude:seat-c').capability, 'blocked', 'team2 has no login');
  assert.equal(r.seats.find((s) => s.id === 'anthropic-api:seat-a').capability, 'blocked');
  assert.equal(r.seats.find((s) => s.id === 'minimax:main').capability, 'legacy');
  assert.equal(r.seats.length, 8);
});

test('a credential value in config is dropped and reported, only references survive', () => {
  const cfg = normalizeUnified({ seats: { 'anthropic-api:seat-a': { apiKey: 'sk-ant-secret-value', credentialRef: 'anthropic-key:api1' } } });
  assert.ok(cfg.warnings.some((w) => /apiKey.*ignored/.test(w)));
  assert.ok(!JSON.stringify(cfg).includes('sk-ant-secret-value'));
  assert.equal(cfg.seats['anthropic-api:seat-a'].credentialRef, 'anthropic-key:api1');
});

test('gateway seats stay blocked until route verification and credential presence are both true', () => {
  const off = registry(allEnabled({ enabled: true }), { cred: true });
  assert.equal(off.seats.find((s) => s.id === 'anthropic-api:seat-a').capability, 'blocked');
  assert.match(off.seats.find((s) => s.id === 'anthropic-api:seat-a').reason, /gateway route/);
  const on = registry(allEnabled({ enabled: true, gatewayRouteVerified: true }), { cred: true });
  const s = on.seats.find((s) => s.id === 'anthropic-api:seat-a');
  assert.equal(s.capability, 'ready');
  assert.equal(s.enabled, true);
  assert.equal(s.billing, 'metered');
});

test('move validation: disabled, same-target no-op, metered authorization, model and effort', () => {
  const off = registry();
  assert.equal(validateMove(off, { from: 'claude:seat-a', to: 'claude:seat-b' }).code, 'feature-disabled');

  const on = registry(allEnabled({ enabled: true }));
  assert.deepEqual(validateMove(on, { from: 'claude:seat-a', to: 'claude:seat-a' }), { ok: true, noop: true, transition: 'noop', source: on.seats[0], target: on.seats[0] });
  const ready = registry(allEnabled({ enabled: true, gatewayRouteVerified: true }), { cred: true });
  const metered = validateMove(ready, { from: 'claude:seat-a', to: 'anthropic-api:seat-a' });
  assert.equal(metered.code, 'metered-not-authorized');
  const legacy = validateMove(on, { from: 'claude:seat-a', to: 'minimax:main' });
  assert.equal(legacy.code, 'unsupported-mode');
  const badModel = validateMove(on, { from: 'claude:seat-a', to: 'claude:seat-b', model: 'nope' });
  assert.equal(badModel.code, 'unsupported-model');
  const badEffort = validateMove(on, { from: 'claude:seat-a', to: 'claude:seat-b', effort: 'max' });
  assert.equal(badEffort.code, 'unsupported-effort');
  const ok = validateMove(on, { from: 'claude:seat-a', to: 'claude:seat-b', model: 'sonnet' });
  assert.equal(ok.ok, true);
  assert.equal(ok.transition, 'stop-and-resume');
});

test('metered seats require explicit authorization even when otherwise ready', () => {
  const on = registry(allEnabled({ enabled: true, gatewayRouteVerified: true }), { cred: true });
  assert.equal(validateMove(on, { from: 'claude:seat-a', to: 'anthropic-api:seat-a' }).code, 'metered-not-authorized');
  const allowed = validateMove(on, { from: 'claude:seat-a', to: 'anthropic-api:seat-a', allowMetered: true });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.transition, 'stop-and-resume-handover');
  assert.ok(allowed.warnings.length >= 1);
});

test('handover transition is labeled, never claimed lossless; gateway-to-gateway stays restart unless proven', () => {
  const on = registry(allEnabled({ enabled: true, gatewayRouteVerified: true }), { cred: true });
  const a = validateMove(on, { from: 'claude:seat-a', to: 'anthropic-api:seat-a', allowMetered: true });
  assert.equal(a.transition, 'stop-and-resume-handover');
  const g = validateMove(on, { from: 'anthropic-api:seat-a', to: 'anthropic-api:seat-b', allowMetered: true });
  assert.equal(g.transition, 'in-process', 'route verified in this synthetic config');
  const notProven = registry(allEnabled({ enabled: true }), { cred: true });
  const g2 = validateMove(notProven, { from: 'anthropic-api:seat-a', to: 'anthropic-api:seat-b', allowMetered: true });
  assert.equal(g2.code, 'unavailable');
});

test('move options and capability table keep every target seat visible and honest', () => {
  const on = registry(allEnabled({ enabled: true }));
  const opts = moveOptions(on, { currentSeat: 'claude:seat-a' });
  assert.equal(opts.length, 8);
  assert.equal(opts.find((o) => o.id === 'claude:seat-a').current, true);
  assert.equal(opts.find((o) => o.id === 'claude:seat-b').eligible, true);
  assert.equal(opts.find((o) => o.id === 'claude:seat-c').eligible, false);
  const table = capabilityTable(on);
  assert.equal(table.length, 8);
  assert.ok(table.every((row) => row.liveAcceptance === 'not-run'));
  assert.equal(table.find((r) => r.seat === 'minimax:main').capability, 'legacy');
});

test('resolveLaunch: native clears gateway/API vars, gateway never exposes a secret in the registry', () => {
  const on = registry(allEnabled({ enabled: true, gatewayRouteVerified: true }), { cred: true });
  const native = resolveLaunch(on, 'claude:seat-b', { accounts });
  assert.equal(native.mode, 'native');
  assert.equal(native.env.GHOSTY_CLAUDE_ACCOUNT, 'team1');
  assert.equal(native.env.CLAUDE_CONFIG_DIR, '/h/.c1');
  assert.ok(native.clear.includes('ANTHROPIC_API_KEY'));
  const gw = resolveLaunch(on, 'anthropic-api:seat-a', { accounts, resolveSecret: () => 'synthetic-token' });
  assert.equal(gw.mode, 'gateway');
  assert.equal(gw.env.ANTHROPIC_AUTH_TOKEN, 'synthetic-token');
  assert.ok(gw.clear.includes('CLAUDE_CONFIG_DIR'));
  assert.ok(!JSON.stringify(on).includes('synthetic-token'));
  assert.throws(() => resolveLaunch(on, 'anthropic-api:seat-a', { accounts, resolveSecret: () => null }), /credential/);
});

test('createUnifiedSeats reads the state file and defaults off when it is missing', () => {
  const dir = tmp('unified-seats-');
  const seats = createUnifiedSeats({ file: join(dir, 'unified-sessions.json'), accounts, hasLogin: (a) => a.id !== 'team2', credentialPresent: () => false, now: () => NOW });
  assert.equal(seats.registry().featureEnabled, false);
  assert.equal(seatForAccount(seats.registry(), 'team1'), 'claude:seat-b');
  assert.equal(seats.launch('claude:seat-b').account, 'team1');
});
