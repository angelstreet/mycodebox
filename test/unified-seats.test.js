import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import {
  SEAT_IDS, normalizeUnified, buildRegistry, validateMove, moveOptions, capabilityTable,
  resolveLaunch, createUnifiedSeats, seatForAccount, seatForCommittedMove, seatForSessionIdentity, transitionFor, buildGatewayLaunchCommand,
  seatOfEnviron, AGENT_SEATS, seatModel,
} from '../unified-seats.js';

const NOW = 1_800_000_000_000;
const accounts = [
  { id: 'default', label: 'Default', email: 'default@example.com', configDir: null },
  { id: 'team1', label: 'Team 1', email: 'team1@example.com', configDir: '/h/.c1' },
  { id: 'team2', label: 'Team 2', email: 'team2@example.com', configDir: '/h/.c2' },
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

test('default registry carries the ten target seats (OpenRouter added 2026-12-03, AI Gateway 2026-12-29), feature off, no credential values', () => {
  const r = registry();
  assert.deepEqual(r.seats.map((s) => s.id), SEAT_IDS);
  assert.equal(r.featureEnabled, false);
  assert.equal(r.allowMetered, false);
  assert.equal(r.seats.find((s) => s.id === 'claude:seat-a').available, true);
  assert.equal(r.seats.find((s) => s.id === 'claude:seat-c').capability, 'blocked', 'team2 has no login');
  assert.equal(r.seats.find((s) => s.id === 'anthropic-api:seat-a').capability, 'blocked');
  assert.equal(r.seats.find((s) => s.id === 'minimax:main').executor, 'anthropic-compatible-login');
  assert.equal(r.seats.find((s) => s.id === 'minimax:main').capability, 'blocked', 'MiniMax CLI login is absent');
  assert.equal(r.seats.length, 10);
  assert.equal(r.seats.find((s) => s.id === 'ai-gateway:main').executor, 'ai-gateway');
});

test('a credential value in config is dropped and reported, only references survive', () => {
  const cfg = normalizeUnified({ seats: { 'anthropic-api:seat-a': { apiKey: 'sk-ant-secret-value', credentialRef: 'anthropic-key:api1' } } });
  assert.ok(cfg.warnings.some((w) => /apiKey.*ignored/.test(w)));
  assert.ok(!JSON.stringify(cfg).includes('sk-ant-secret-value'));
  assert.equal(cfg.seats['anthropic-api:seat-a'].credentialRef, 'anthropic-key:api1');
});

test('gateway seats stay blocked even with a credential and a verified route: configuration is not an executor', () => {
  const config = { enabled: true, gatewayRouteVerified: true, seats: { 'gateway:fake': { enabled: true, mode: 'gateway', credentialRef: 'env:FAKE', baseUrl: 'https://gateway.invalid' } } };
  const off = buildRegistry({ config, credentialPresent: () => true });
  const blocked = off.seats.find((s) => s.id === 'gateway:fake');
  assert.equal(blocked.capability, 'blocked');
  assert.match(blocked.reason, /executor/);
  assert.equal(blocked.executor, 'none');
  const on = buildRegistry({ config, credentialPresent: () => true });
  const s = on.seats.find((seat) => seat.id === 'gateway:fake');
  assert.equal(s.capability, 'blocked');
  assert.equal(s.billing, 'metered');
  assert.equal(s.executor, 'none');
});

test('legacy gateways report billing unknown, never a guessed plan', () => {
  const r = registry();
  assert.equal(r.seats.find((s) => s.id === 'minimax:main').billing, 'subscription');
  assert.equal(r.seats.find((s) => s.id === 'minimax:main').capability, 'blocked');
  assert.equal(r.seats.find((s) => s.id === 'opencode-go:main').billing, 'unknown');
});

test('move validation: disabled, same-target no-op, metered authorization, model and effort', () => {
  const off = registry();
  assert.equal(validateMove(off, { from: 'claude:seat-a', to: 'claude:seat-b' }).code, 'feature-disabled');

  const on = registry(allEnabled({ enabled: true }));
  assert.deepEqual(validateMove(on, { from: 'claude:seat-a', to: 'claude:seat-a' }), { ok: true, noop: true, transition: 'noop', source: on.seats[0], target: on.seats[0] });
  const gateway = validateMove(on, { from: 'claude:seat-a', to: 'anthropic-api:seat-a' });
  assert.equal(gateway.code, 'unavailable');
  assert.match(gateway.reason, /No key file/);
  const minimax = validateMove(on, { from: 'claude:seat-a', to: 'minimax:main' });
  assert.equal(minimax.code, 'unavailable');
  const badModel = validateMove(on, { from: 'claude:seat-a', to: 'claude:seat-b', model: 'nope' });
  assert.equal(badModel.code, 'unsupported-model');
  const badEffort = validateMove(on, { from: 'claude:seat-a', to: 'claude:seat-b', effort: 'extreme' });
  assert.equal(badEffort.code, 'unsupported-effort');
  const ok = validateMove(on, { from: 'claude:seat-a', to: 'claude:seat-b', model: 'sonnet', effort: 'high' });
  assert.equal(ok.ok, true);
  assert.equal(ok.transition, 'stop-and-resume');
  assert.deepEqual(ok.selected, { model: 'sonnet', effort: 'high' });
});

test('a move to the MiniMax seat carries the chosen model: M3 by default, M4 when asked (owner 2026-12-05)', () => {
  const on = registry(allEnabled({ enabled: true }), { cred: true });
  const target = on.seats.find((s) => s.id === 'minimax:main');
  assert.equal(target.available, true, target.reason);
  const dflt = validateMove(on, { from: 'claude:seat-a', to: 'minimax:main' });
  assert.equal(dflt.ok, true, dflt.reason);
  assert.equal(dflt.selected.model, null, 'no model asked: the start resolves the documented default');
  const m3 = validateMove(on, { from: 'claude:seat-a', to: 'minimax:main', model: 'MiniMax-M3' });
  assert.equal(m3.ok, true, m3.reason);
  assert.equal(m3.selected.model, 'MiniMax-M3[1m]', 'the bare M3 resolves to the listed [1m] entry');
  assert.equal(validateMove(on, { from: 'claude:seat-a', to: 'minimax:main', model: 'MiniMax-M4' }).selected.model, 'MiniMax-M4');
  assert.equal(validateMove(on, { from: 'claude:seat-a', to: 'minimax:main', model: 'MiniMax-9' }).code, 'unsupported-model');
  const opt = moveOptions(on, { currentSeat: 'claude:seat-a' }).find((o) => o.id === 'minimax:main');
  assert.deepEqual(opt.models, ['MiniMax-M4', 'MiniMax-M3[1m]', 'DeepSeek-Flash']);
  assert.equal(opt.defaultModel, 'MiniMax-M3[1m]', 'the sheet preselects M3, so a move never silently switches to M4');
});

test('metered native seats still require explicit authorization and the handover label', () => {
  // A synthetic native metered seat exercises the billing gate without pretending a gateway executor exists.
  const on = registry(allEnabled({ enabled: true }));
  const target = { ...on.seats.find((s) => s.id === 'claude:seat-b'), id: 'claude:metered', billing: 'metered', available: true, enabled: true, reason: null };
  const synthetic = { ...on, seats: [...on.seats, target] };
  assert.equal(validateMove(synthetic, { from: 'claude:seat-a', to: 'claude:metered' }).code, 'metered-not-authorized');
  const allowed = validateMove(synthetic, { from: 'claude:seat-a', to: 'claude:metered', allowMetered: true });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.transition, 'stop-and-resume');
  const native = on.seats.find((s) => s.id === 'claude:seat-a');
  const gateway = { ...native, id: 'gateway:fake', mode: 'gateway', billing: 'metered' };
  assert.equal(transitionFor(native, gateway), 'stop-and-resume-handover');
  assert.equal(transitionFor(gateway, { ...gateway, id: 'gateway:fake-2' }, { gatewayRouteVerified: true }), 'in-process');
});

test('move options hide the Anthropic API-key seats; the capability table still lists them', () => {
  const on = registry(allEnabled({ enabled: true }));
  const opts = moveOptions(on, { currentSeat: 'claude:seat-a' });
  assert.equal(opts.length, 8);
  assert.equal(opts.find((o) => o.id === 'claude:seat-a').current, true);
  assert.equal(opts.find((o) => o.id === 'claude:seat-b').eligible, true);
  assert.equal(opts.find((o) => o.id === 'claude:seat-c').eligible, false);
  assert.equal(opts.find((o) => o.id === 'anthropic-api:seat-a'), undefined, 'no switch row for an API-key seat');
  assert.equal(moveOptions(on, { currentSeat: 'anthropic-api:seat-a' }).find((o) => o.id === 'anthropic-api:seat-a')?.current, true, 'its own session still sees the current row');
  const table = capabilityTable(on);
  assert.equal(table.length, 10);
  assert.ok(table.every((row) => row.liveAcceptance === 'not-run'));
  assert.equal(table.find((r) => r.seat === 'minimax:main').capability, 'blocked');
  assert.equal(table.find((r) => r.seat === 'anthropic-api:seat-a').executor, 'anthropic-api-key');
});

test('move options carry the usage naming for every provider: account label and mailbox, product and plan, pay as you go', () => {
  const config = {
    enabled: true,
    seats: {
      'claude:seat-a': { enabled: true },
      'claude:seat-b': { enabled: true },
      'codex:main': { enabled: true, mode: 'gateway', provider: 'codex', billing: 'subscription', executor: 'claude-code-proxy', baseUrl: 'http://127.0.0.1:18765', credentialRef: 'env:PROXY', models: ['gpt-x'] },
      'minimax:main': { enabled: true, billing: 'subscription' },
      'opencode-go:main': { enabled: true },
      'anthropic-api:seat-a': { enabled: true },
      'openrouter:main': { enabled: true },
    },
  };
  const reg = buildRegistry({ config: normalizeUnified(config), accounts, proxyHealthy: true, credentialPresent: () => true });
  const opts = moveOptions(reg, { currentSeat: 'claude:seat-a' });
  const by = (id) => opts.find((o) => o.id === id);
  assert.equal(by('claude:seat-a').displayLabel, 'Default');
  assert.equal(by('claude:seat-a').displayDetail, 'default@example.com');
  assert.equal(by('claude:seat-b').displayLabel, 'Team 1');
  assert.equal(by('claude:seat-b').displayDetail, 'team1@example.com');
  assert.deepEqual([by('codex:main').displayLabel, by('codex:main').displayDetail], ['Codex', 'ChatGPT Plus']);
  assert.deepEqual([by('minimax:main').displayLabel, by('minimax:main').displayDetail], ['MiniMax', 'Token Plan']);
  assert.deepEqual([by('opencode-go:main').displayLabel, by('opencode-go:main').displayDetail], ['OpenCode', 'Go']);
  assert.equal(by('anthropic-api:seat-a'), undefined, 'the API-key seats are hidden from the sheet');
  assert.deepEqual([by('openrouter:main').displayLabel, by('openrouter:main').displayDetail], ['OpenRouter', 'Pay as you go']);
  // Every eligible seat offers a model dropdown, with the New session dialog's choices and default (owner 2026-12-05).
  assert.deepEqual(by('claude:seat-b').models, ['opus', 'sonnet', 'haiku', 'fable']);
  assert.equal(by('claude:seat-b').defaultModel, 'sonnet');
  assert.deepEqual(by('codex:main').models, ['gpt-x']);
  assert.equal(by('codex:main').defaultModel, 'gpt-x', 'a one-model seat still gets a dropdown');
  assert.equal(by('minimax:main').defaultModel, 'MiniMax-M3[1m]');
});

test('the seat sheet offers Codex and OpenCode the same model catalogs as New session', () => {
  const providerModels = {
    codex: { models: ['gpt-6.1-sol', 'gpt-6-luna'], default: 'gpt-6.1-sol' },
    opencode: { models: ['deepseek/deepseek-v4.1-flash-1214:free', 'deepseek/deepseek-v4.1-flash-1214', 'z-ai/glm-5.3-flash:free', 'z-ai/glm-5.3-flash', 'z-ai/glm-5.4', 'nvidia/nemotron-3.5-super-vl:free'], default: 'deepseek/deepseek-v4.1-flash-1214:free' },
  };
  const config = { enabled: true, seats: {
    'claude:seat-a': { enabled: true },
    'codex:main': { enabled: true, mode: 'gateway', provider: 'codex', billing: 'subscription', executor: 'claude-code-proxy', baseUrl: 'http://127.0.0.1:18765', credentialRef: 'env:PROXY', models: ['gpt-6-sol'] },
    'opencode-go:main': { enabled: true, mode: 'gateway', provider: 'opencode-go', billing: 'subscription', executor: 'claude-code-proxy', baseUrl: 'http://127.0.0.1:18765', credentialRef: 'env:PROXY', models: ['opencode-go/deepseek-v4.1-flash'] },
  } };
  const reg = buildRegistry({ config: normalizeUnified(config), accounts, proxyHealthy: true, credentialPresent: () => true, providerModels });
  const opts = moveOptions(reg, { currentSeat: 'claude:seat-a' });
  const by = (id) => opts.find((o) => o.id === id);
  assert.deepEqual(by('codex:main').models, ['gpt-6.1-sol', 'gpt-6-luna'], 'the seat drops its stale gpt-6-sol for the New session list');
  assert.equal(by('codex:main').defaultModel, 'gpt-6.1-sol');
  // The proxy launches opencode-go/<model>, so the value is resolved and the label stays the New session name.
  assert.deepEqual(by('opencode-go:main').models, ['opencode-go/deepseek-v4.1-flash', 'opencode-go/glm-5.3-flash', 'opencode-go/glm-5.4', 'opencode/nemotron-3.5-super-vl-free']);
  assert.equal(by('opencode-go:main').modelLabels['opencode-go/deepseek-v4.1-flash'], 'deepseek-v4.1-flash-1214');
  assert.equal(by('opencode-go:main').defaultModel, 'opencode-go/deepseek-v4.1-flash');
  assert.equal(validateMove(reg, { from: 'claude:seat-a', to: 'opencode-go:main', model: 'opencode-go/glm-5.3-flash' }).ok, true, 'a catalog choice validates and is the model the launch passes');
  assert.equal(by('claude:seat-a').models, undefined, 'the current row shows no picker');
  // The bridge refuses an id outside its /v1/models list, so the dropdown keeps only those it runs.
  const bridged = buildRegistry({ config: normalizeUnified(config), accounts, proxyHealthy: true, credentialPresent: () => true, providerModels,
    proxyModels: new Set(['gpt-6.1-sol', 'opencode-go/deepseek-v4.1-flash', 'opencode-go/glm-5.3-flash']) });
  const bo = (id) => moveOptions(bridged, { currentSeat: 'claude:seat-a' }).find((o) => o.id === id);
  assert.deepEqual(bo('codex:main').models, ['gpt-6.1-sol']);
  assert.deepEqual(bo('opencode-go:main').models, ['opencode-go/deepseek-v4.1-flash', 'opencode-go/glm-5.3-flash']);
  assert.deepEqual(Object.keys(bo('opencode-go:main').modelLabels), ['opencode-go/deepseek-v4.1-flash', 'opencode-go/glm-5.3-flash']);
});

test('resolveLaunch: native clears gateway/API vars, gateway refuses without an executor', () => {
  const on = registry(allEnabled({ enabled: true, gatewayRouteVerified: true }), { cred: true });
  const native = resolveLaunch(on, 'claude:seat-b', { accounts });
  assert.equal(native.mode, 'native');
  assert.equal(native.env.GHOSTY_CLAUDE_ACCOUNT, 'team1');
  assert.equal(native.env.CLAUDE_CONFIG_DIR, '/h/.c1');
  assert.ok(native.clear.includes('ANTHROPIC_API_KEY'));
  assert.throws(() => resolveLaunch(on, 'anthropic-api:seat-a', { accounts }), /no key for/);
  assert.ok(!JSON.stringify(on).includes('synthetic-token'));
});

test('createUnifiedSeats reads the state file and defaults off when it is missing', () => {
  const dir = tmp('unified-seats-');
  const seats = createUnifiedSeats({ file: join(dir, 'unified-sessions.json'), accounts, hasLogin: (a) => a.id !== 'team2', credentialPresent: () => false, now: () => NOW });
  assert.equal(seats.registry().featureEnabled, false);
  assert.equal(seatForAccount(seats.registry(), 'team1'), 'claude:seat-b');
  assert.equal(seats.launch('claude:seat-b').account, 'team1');
});

test('a live gateway seat is recovered only from its committed move and matching process identity', () => {
  const reg = buildRegistry({ config: { enabled: true, seats: {
    'codex:main': { enabled: true, mode: 'gateway', executor: 'claude-code-proxy', provider: 'codex', billing: 'subscription', baseUrl: 'http://127.0.0.1:18765', models: ['gpt-6-sol'], credentialRef: 'env:PROXY' },
  } }, proxyHealthy: true, credentialPresent: () => true });
  const move = { state: 'committed', request: { to: 'codex:main', model: 'gpt-6-sol' }, verified: { processId: 321, model: 'gpt-6-sol' } };
  assert.equal(seatForCommittedMove(reg, { move, processId: 321, model: 'gpt-6-sol' }), 'codex:main');
  assert.equal(seatForSessionIdentity(reg, { move, processId: 321, model: 'gpt-6-sol', account: 'default' }), 'codex:main', 'a committed gateway identity wins over the default account fallback');
  assert.equal(seatForCommittedMove(reg, { move, processId: 322, model: 'gpt-6-sol' }), null, 'a restarted/replaced process is not attributed to the old move');
  assert.equal(seatForCommittedMove(reg, { move, processId: 321, model: 'other-model' }), null, 'a model changed outside the move is not attributed to the old seat');
  assert.equal(seatForSessionIdentity(reg, { move, processId: 322, model: 'gpt-6-sol', account: 'default' }), 'claude:seat-a', 'a mismatched process falls back to its native account');
  assert.equal(seatForCommittedMove(reg, { move: { ...move, state: 'failed' }, processId: 321, model: 'gpt-6-sol' }), null);
});

test('a claude-code-proxy seat is ready only while the bridge is healthy, and launches Claude at it', () => {
  const config = { enabled: true, seats: { 'anthropic-api:seat-a': { enabled: true, mode: 'gateway', executor: 'claude-code-proxy', baseUrl: 'http://127.0.0.1:18765', credentialRef: 'env:PROXY', models: ['opencode-go/deepseek-v4.1-flash'] } } };
  const down = buildRegistry({ config, proxyHealthy: false });
  const sDown = down.seats.find((s) => s.id === 'anthropic-api:seat-a');
  assert.equal(sDown.executor, 'claude-code-proxy');
  assert.equal(sDown.available, false);
  assert.match(sDown.reason, /not reachable/);
  const up = buildRegistry({ config, proxyHealthy: true });
  const sUp = up.seats.find((s) => s.id === 'anthropic-api:seat-a');
  assert.equal(sUp.available, true);
  const launch = resolveLaunch(up, 'anthropic-api:seat-a', {});
  assert.equal(launch.mode, 'gateway');
  assert.equal(launch.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:18765');
  assert.equal(launch.env.ANTHROPIC_MODEL, 'opencode-go/deepseek-v4.1-flash');
  assert.ok(launch.clear.includes('ANTHROPIC_API_KEY'));
});

test('a claude-code-proxy gateway seat is a movable target (handover, not native-only)', () => {
  const config = { enabled: true, seats: {
    'claude:seat-a': { enabled: true },
    'codex:main': { enabled: true, mode: 'gateway', executor: 'claude-code-proxy', provider: 'codex', billing: 'subscription', baseUrl: 'http://127.0.0.1:18765', models: ['gpt-6-sol'], credentialRef: 'env:PROXY' },
  } };
  const reg = buildRegistry({ config, proxyHealthy: true });
  const v = validateMove(reg, { from: 'claude:seat-a', to: 'codex:main' });
  assert.equal(v.ok, true);
  assert.equal(v.transition, 'stop-and-resume-handover');
  const opts = moveOptions(reg, { currentSeat: 'claude:seat-a' });
  assert.equal(opts.find((o) => o.id === 'codex:main').eligible, true);
  // a gateway seat with no executor stays refused
  const none = buildRegistry({ config: { enabled: true, seats: { 'anthropic-api:seat-a': { enabled: true } } }, proxyHealthy: true });
  assert.equal(validateMove(none, { from: 'claude:seat-a', to: 'anthropic-api:seat-a' }).code, 'unavailable');
  const noExecutor = buildRegistry({ config: { enabled: true, seats: { 'gateway:fake': { enabled: true, mode: 'gateway', credentialRef: 'env:FAKE' } } }, proxyHealthy: true });
  assert.equal(validateMove(noExecutor, { from: 'claude:seat-a', to: 'gateway:fake' }).code, 'unsupported-mode');
});

test('an anthropic-api-key seat is ready when its key file exists and launches with the key', () => {
  const config = { enabled: true, seats: { 'anthropic-api:seat-a': { enabled: true, mode: 'gateway', executor: 'anthropic-api-key', provider: 'anthropic-api', billing: 'metered', baseUrl: 'https://api.anthropic.com', credentialRef: 'anthropic-key:individual', models: ['claude-sonnet-4-6'] } } };
  assert.equal(buildRegistry({ config, credentialPresent: () => false }).seats.find((s) => s.id === 'anthropic-api:seat-a').available, false);
  const up = buildRegistry({ config, credentialPresent: () => true });
  const s = up.seats.find((x) => x.id === 'anthropic-api:seat-a');
  assert.equal(s.available, true);
  assert.equal(s.executor, 'anthropic-api-key');
  const launch = resolveLaunch(up, 'anthropic-api:seat-a', { resolveSecret: () => 'synthetic-key' });
  assert.equal(launch.env.ANTHROPIC_API_KEY, 'synthetic-key');
  assert.equal(launch.env.ANTHROPIC_MODEL, 'claude-sonnet-4-6');
});

test('the two Anthropic API seats resolve separate key references', () => {
  const config = { enabled: true, seats: {
    'anthropic-api:seat-a': { enabled: true },
    'anthropic-api:seat-b': { enabled: true },
  } };
  const r = buildRegistry({ config, credentialPresent: (ref) => ref === 'anthropic-key:api1' });
  const a = r.seats.find((s) => s.id === 'anthropic-api:seat-a');
  const b = r.seats.find((s) => s.id === 'anthropic-api:seat-b');
  assert.equal(a.executor, 'anthropic-api-key');
  assert.equal(a.credentialRef, 'anthropic-key:api1');
  assert.equal(a.available, true);
  assert.equal(b.executor, 'anthropic-api-key');
  assert.equal(b.credentialRef, 'anthropic-key:api2');
  assert.equal(b.available, false);
  assert.match(b.reason, /No key file/);
});

test('MiniMax runs on its subscription login through an apiKeyHelper, never a resolved token', () => {
  const config = { enabled: true, seats: { 'minimax:main': { enabled: true } } };
  const down = buildRegistry({ config, credentialPresent: () => false });
  const blocked = down.seats.find((s) => s.id === 'minimax:main');
  assert.equal(blocked.executor, 'anthropic-compatible-login');
  assert.equal(blocked.credentialRef, 'mcode-login:en');
  assert.equal(blocked.available, false);
  assert.match(blocked.reason, /mcode login/);

  const asked = new Set();
  const up = buildRegistry({ config, credentialPresent: (ref) => { asked.add(ref); return true; } });
  assert.ok(asked.has('mcode-login:en'));
  const seat = up.seats.find((s) => s.id === 'minimax:main');
  assert.equal(seat.available, true);
  assert.equal(seat.billing, 'subscription');
  const launch = resolveLaunch(up, 'minimax:main', { resolveSecret: () => { throw new Error('a login seat must not resolve a secret'); } });
  assert.equal(launch.env.ANTHROPIC_BASE_URL, 'https://agent.minimax.io/mavis/api/v1/llm');
  assert.equal(launch.env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(launch.env.ANTHROPIC_MODEL, 'MiniMax-M4');
  assert.ok(launch.clear.includes('ANTHROPIC_AUTH_TOKEN'));
  assert.equal(validateMove(up, { from: 'claude:seat-a', to: 'minimax:main' }).ok, true);

  const wrongRef = buildRegistry({ config: { enabled: true, seats: { 'minimax:main': { enabled: true, credentialRef: 'anthropic-key:minimax' } } }, credentialPresent: () => true });
  assert.match(wrongRef.seats.find((s) => s.id === 'minimax:main').reason, /mcode-login/);
});

test('a MiniMax API key still works through the compatible-key executor when configured', () => {
  const config = { enabled: true, seats: { 'minimax:main': { enabled: true, executor: 'anthropic-compatible-key', credentialRef: 'anthropic-key:minimax', baseUrl: 'https://api.minimax.io/anthropic', models: ['MiniMax-M4[1m]'] } } };
  const down = buildRegistry({ config, credentialPresent: () => false });
  const blocked = down.seats.find((s) => s.id === 'minimax:main');
  assert.equal(blocked.executor, 'anthropic-compatible-key');
  assert.equal(blocked.available, false);
  assert.match(blocked.reason, /No key file/);

  const up = buildRegistry({ config, credentialPresent: () => true });
  const seat = up.seats.find((s) => s.id === 'minimax:main');
  assert.equal(seat.available, true);
  assert.equal(seat.billing, 'subscription');
  const launch = resolveLaunch(up, 'minimax:main', { resolveSecret: () => 'synthetic-minimax-key' });
  assert.equal(launch.env.ANTHROPIC_BASE_URL, 'https://api.minimax.io/anthropic');
  assert.equal(launch.env.ANTHROPIC_AUTH_TOKEN, 'synthetic-minimax-key');
  assert.equal(launch.env.ANTHROPIC_MODEL, 'MiniMax-M4[1m]');
  assert.ok(launch.clear.includes('CLAUDE_CONFIG_DIR'));
  assert.equal(validateMove(up, { from: 'claude:seat-a', to: 'minimax:main' }).ok, true);
  assert.ok(!JSON.stringify(seat).includes('synthetic-minimax-key'));
});

test('key-backed executors refuse environment references the launch path cannot safely transfer', () => {
  const config = { enabled: true, seats: { 'minimax:main': { enabled: true, executor: 'anthropic-compatible-key', credentialRef: 'env:MINIMAX_KEY' } } };
  const r = buildRegistry({ config, credentialPresent: () => true });
  const seat = r.seats.find((s) => s.id === 'minimax:main');
  assert.equal(seat.available, false);
  assert.match(seat.reason, /protected provider key file/);
});

test('gateway commands include the selected model and effort without embedding provider keys', () => {
  const dir = tmp('unified-gateway-command-');
  const runner = join(dir, 'claude-stub');
  const output = join(dir, 'output.txt');
  const keyFile = join(dir, 'minimax.key');
  writeFileSync(keyFile, 'synthetic-minimax-key\n', { mode: 0o600 });
  writeFileSync(runner, `#!/bin/sh\nprintf '%s\\n' "$ANTHROPIC_AUTH_TOKEN" "$ANTHROPIC_BASE_URL" "$ANTHROPIC_MODEL" "$@" > ${JSON.stringify(output)}\n`, { mode: 0o700 });

  const proxy = buildGatewayLaunchCommand({ executor: 'claude-code-proxy', baseUrl: 'http://127.0.0.1:18765', model: 'gpt-6-sol', effort: 'high', claudeCommand: runner });
  assert.match(proxy, /--model/);
  assert.match(proxy, /--effort/);
  assert.match(proxy, /ANTHROPIC_AUTH_TOKEN=unified-proxy/);
  execFileSync('/bin/bash', ['-c', proxy]);
  assert.deepEqual(readFileSync(output, 'utf8').trim().split('\n'), ['unified-proxy', 'http://127.0.0.1:18765', 'gpt-6-sol', '--model', 'gpt-6-sol', '--effort', 'high']);

  const minimax = buildGatewayLaunchCommand({ executor: 'anthropic-compatible-key', baseUrl: 'https://api.minimax.io/anthropic', model: 'MiniMax-M4[1m]', effort: 'low', claudeCommand: runner, keyFile });
  assert.match(minimax, /ANTHROPIC_DEFAULT_SONNET_MODEL='MiniMax-M4\[1m\]'/);
  assert.match(minimax, /CLAUDE_CODE_AUTO_COMPACT_WINDOW=524288/);
  assert.match(minimax, /--model/);
  assert.match(minimax, /--effort/);
  assert.ok(minimax.includes(keyFile));
  assert.doesNotMatch(minimax, /synthetic-minimax-key/);
  assert.doesNotMatch(minimax, /CLAUDE_CONFIG_DIR=/);
  execFileSync('/bin/bash', ['-c', minimax]);
  assert.deepEqual(readFileSync(output, 'utf8').trim().split('\n'), ['synthetic-minimax-key', 'https://api.minimax.io/anthropic', 'MiniMax-M4[1m]', '--model', 'MiniMax-M4[1m]', '--effort', 'low']);
});

test('a subscription-login launch passes the apiKeyHelper settings file and no token', () => {
  const dir = tmp('unified-login-command-');
  const runner = join(dir, 'claude-stub');
  const output = join(dir, 'output.txt');
  const settingsFile = join(dir, 'settings.json');
  writeFileSync(runner, `#!/bin/sh\nprintf '%s\\n' "\${ANTHROPIC_AUTH_TOKEN:-none}" "$ANTHROPIC_BASE_URL" "$CLAUDE_CODE_API_KEY_HELPER_TTL_MS" "$@" > ${JSON.stringify(output)}\n`, { mode: 0o700 });
  assert.throws(() => buildGatewayLaunchCommand({ executor: 'anthropic-compatible-login', baseUrl: 'https://x.test/llm', model: 'MiniMax-M4', claudeCommand: runner }), /settings file/);
  const cmd = buildGatewayLaunchCommand({ executor: 'anthropic-compatible-login', baseUrl: 'https://x.test/llm', model: 'MiniMax-M4', claudeCommand: runner, settingsFile });
  execFileSync('/bin/bash', ['-c', cmd], { env: { ...process.env, ANTHROPIC_AUTH_TOKEN: 'inherited-must-be-cleared' } });
  assert.deepEqual(readFileSync(output, 'utf8').trim().split('\n'), ['none', 'https://x.test/llm', '300000', '--settings', settingsFile, '--model', 'MiniMax-M4']);
});

test('a seat-tagged launch carries GHOSTY_UNIFIED_SEAT and the first prompt after the model (owner 2026-12-03)', () => {
  const dir = tmp('unified-seat-tag-');
  const runner = join(dir, 'claude-stub');
  const output = join(dir, 'output.txt');
  const settingsFile = join(dir, 'settings.json');
  writeFileSync(runner, `#!/bin/sh\nprintf '%s\\n' "$GHOSTY_UNIFIED_SEAT" "\${GHOSTY_CLAUDE_ACCOUNT:-none}" "$@" > ${JSON.stringify(output)}\n`, { mode: 0o700 });
  const env = { ...process.env, GHOSTY_CLAUDE_ACCOUNT: 'team1' };
  for (const [executor, extra] of [['claude-code-proxy', { baseUrl: 'http://127.0.0.1:18765' }], ['anthropic-compatible-login', { baseUrl: 'https://x.test/llm', settingsFile }], ['anthropic-api-key', { settingsFile }]]) {
    const cmd = buildGatewayLaunchCommand({ executor, model: 'm1', claudeCommand: runner, seatId: 'minimax:main', extraArgs: ` 'first prompt'`, ...extra });
    execFileSync('/bin/bash', ['-c', cmd], { env });
    const out = readFileSync(output, 'utf8').trim().split('\n');
    assert.equal(out[0], 'minimax:main', executor);
    assert.equal(out[1], 'none', `${executor}: a seat process carries no Claude account marker`);
    assert.equal(out.at(-1), 'first prompt', executor);
  }
  assert.throws(() => buildGatewayLaunchCommand({ executor: 'claude-code-proxy', baseUrl: 'http://x', model: 'm', claudeCommand: runner, seatId: "x'; rm -rf /" }), /invalid seat id/);
});

test('the seat marker names a gateway seat; a committed move still wins and a native id is ignored', () => {
  assert.equal(seatOfEnviron(`PATH=/bin\0GHOSTY_UNIFIED_SEAT=minimax:main\0HOME=/h`), 'minimax:main');
  assert.equal(seatOfEnviron('PATH=/bin'), null);
  assert.equal(seatOfEnviron('GHOSTY_UNIFIED_SEAT=bad seat'), null);
  const reg = registry({ enabled: true });
  assert.equal(seatForSessionIdentity(reg, { seatMarker: 'minimax:main', account: 'default' }), 'minimax:main');
  assert.equal(seatForSessionIdentity(reg, { seatMarker: 'claude:seat-b', account: 'default' }), seatForAccount(reg, 'default'));
  assert.equal(AGENT_SEATS.minimax, 'minimax:main');
  assert.equal(AGENT_SEATS.codex, 'codex:main');
  assert.equal(AGENT_SEATS.opencode, 'opencode-go:main');
  assert.equal(seatModel({ models: ['MiniMax-M4', 'MiniMax-M3'] }, 'minimax/MiniMax-M3'), 'MiniMax-M3');
  assert.equal(seatModel({ models: ['MiniMax-M4', 'MiniMax-M3[1m]'] }, 'minimax/MiniMax-M3'), 'MiniMax-M3[1m]');
  assert.equal(seatModel({ models: ['MiniMax-M4'] }, null), 'MiniMax-M4');
  assert.equal(seatModel({ models: ['gpt-6-sol'] }, 'gpt-6.1-sol'), 'gpt-6-sol', 'a model the seat does not list falls back to its first');
  // owner 2026-12-05: the MiniMax seat lists M4 first, but a launch that names no model (a move to it, cbsession -S) must
  // start the documented M3, never silently M4; an explicit M3 or M4 is still honoured.
  const mm = { id: 'minimax:main', models: ['MiniMax-M4', 'MiniMax-M3[1m]', 'DeepSeek-Flash'] };
  assert.equal(seatModel(mm, null), 'MiniMax-M3[1m]', 'no model asked: M3, not the first listed M4');
  assert.equal(seatModel(mm, 'MiniMax-M3'), 'MiniMax-M3[1m]');
  assert.equal(seatModel(mm, 'MiniMax-M4'), 'MiniMax-M4');
  // A native Claude seat launches on the New session dialog's default, sonnet, when no model is asked (owner 2026-12-05).
  const claude = { id: 'claude:seat-a', provider: 'claude', mode: 'native', models: ['opus', 'sonnet', 'haiku', 'fable'] };
  assert.equal(seatModel(claude, null), 'sonnet');
  assert.equal(seatModel(claude, 'fable'), 'fable', 'fable is a listed choice now, as in the New session dialog');
});


test('ai-gateway seat: prepaid, needs the private key file, defaults to the Token Pass model and can launch Sonnet 5.6 without the key in the command', () => {
  const config = { enabled: true, seats: { 'ai-gateway:main': { enabled: true } } };
  const missing = buildRegistry({ config, credentialPresent: (ref) => ref !== 'ai-gateway-key:main' });
  const blocked = missing.seats.find((s) => s.id === 'ai-gateway:main');
  assert.equal(blocked.available, false);
  assert.equal(blocked.capability, 'blocked');
  assert.match(blocked.reason, /key file/);

  const reg = buildRegistry({ config, credentialPresent: (ref) => ref === 'ai-gateway-key:main' });
  const seat = reg.seats.find((s) => s.id === 'ai-gateway:main');
  assert.equal(seat.available, true);
  assert.equal(seat.billing, 'prepaid');
  assert.equal(seat.executor, 'ai-gateway');
  assert.equal(seat.models[0], 'deepseek/deepseek-v4.1-flash', 'Token Pass model is the default');
  assert.ok(seat.models.includes('anthropic/claude-sonnet-5.6'), 'Sonnet 5.6 stays available on the balance');
  assert.equal(validateMove(reg, { from: 'claude:seat-a', to: 'ai-gateway:main' }).ok, true, 'prepaid is not metered: no allowMetered needed');
  assert.equal(moveOptions(reg, { currentSeat: 'claude:seat-a' }).find((o) => o.id === 'ai-gateway:main').eligible, true);

  const launch = resolveLaunch(reg, 'ai-gateway:main', { resolveSecret: () => 'synthetic-gw-key' });
  assert.equal(launch.env.ANTHROPIC_BASE_URL, 'https://ai-gateway.vercel.sh/claude-code');
  assert.equal(launch.env.ANTHROPIC_AUTH_TOKEN, 'synthetic-gw-key');
  assert.equal(launch.env.ANTHROPIC_API_KEY, '');
  assert.equal(launch.env.ANTHROPIC_MODEL, 'deepseek/deepseek-v4.1-flash');
  assert.equal(launch.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY, '1');

  const cmd = buildGatewayLaunchCommand({
    executor: 'ai-gateway', baseUrl: 'https://ai-gateway.vercel.sh/claude-code', model: 'anthropic/claude-sonnet-5.6',
    claudeCommand: 'claude', keyFile: '/state/secrets/vercel-ai-gateway.env', seatId: 'ai-gateway:main',
  });
  assert.match(cmd, /GHOSTY_UNIFIED_SEAT='ai-gateway:main'/);
  assert.match(cmd, /ANTHROPIC_BASE_URL='https:\/\/ai-gateway\.vercel\.sh\/claude-code'/);
  assert.match(cmd, /ANTHROPIC_MODEL='anthropic\/claude-sonnet-5\.6'/);
  assert.match(cmd, /--model .*anthropic\/claude-sonnet-5\.6/);
  assert.match(cmd, /export ANTHROPIC_API_KEY=/, 'the empty API key keeps Claude Code on the bearer auth token');
  assert.match(cmd, /vercel-ai-gateway\.env/);
  assert.match(cmd, /AI_GATEWAY_API_KEY/);
  assert.match(cmd, /CLAUDE_CODE_EFFORT_LEVEL=medium/, 'gateway default effort is moderate, not max');
  assert.doesNotMatch(cmd, /CLAUDE_CODE_EFFORT_LEVEL=max/);
  const cmdEffort = buildGatewayLaunchCommand({
    executor: 'ai-gateway', baseUrl: 'https://ai-gateway.vercel.sh/claude-code', model: 'anthropic/claude-sonnet-5.6',
    claudeCommand: 'claude', keyFile: '/state/secrets/vercel-ai-gateway.env', seatId: 'ai-gateway:main', effort: 'high',
  });
  assert.match(cmdEffort, /--effort .*high/);
  assert.doesNotMatch(cmdEffort, /CLAUDE_CODE_EFFORT_LEVEL/, 'an explicit effort flag overrides the default env');
});
