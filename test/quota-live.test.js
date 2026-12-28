// Live quota sources (TASK-44): Codex via a fake app-server script, MiniMax via an injected fetch and token reader.
// Nothing here touches the real codex binary, the network or any auth file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createQuota, readCodex, readMinimax, readMinimaxLogin, parseMinimaxRemains, askCodex, readOpenCode, parseOpencodeUsage, POLL_MS } from '../quota.js';
import { tmp } from './helpers-tmp.js';

const FAKE = fileURLToPath(new URL('./fixtures/fake-codex-app-server.mjs', import.meta.url));
const fakeCmd = () => ({ file: process.execPath, args: [FAKE] });
const withMode = async (mode, fn) => { const old = process.env.FAKE_MODE; process.env.FAKE_MODE = mode; try { return await fn(); } finally { if (old === undefined) delete process.env.FAKE_MODE; else process.env.FAKE_MODE = old; } };
const NOW = 1791099000 * 1000;   // before the fake's resets

test('codex: JSON-RPC round trip yields the 5h and weekly windows', async () => {
  const c = await readCodex({ codexCmd: fakeCmd() }, NOW);
  assert.equal(c.stale, false);
  assert.equal(c.error, undefined);
  assert.equal(c.planType, 'plus');
  assert.deepEqual(c.windows.map((w) => [w.name, w.usedPercent, w.resetsAt]), [['5h', 0, 1791100000], ['week', 32, 1791600000]]);
});

test('codex: a passed reset reads as 0 / expired', async () => {
  const cfg = { codexCmd: fakeCmd() };
  await readCodex(cfg, NOW);
  const later = await readCodex(cfg, 1791100500 * 1000 - 1);   // cached, 5h window passed
  assert.deepEqual(later.windows.map((w) => [w.name, w.usedPercent, !!w.expired]), [['5h', 0, true], ['week', 32, false]]);
});

test('codex: the cache holds for 5 minutes, then asks again', async () => {
  const cfg = { codexCmd: fakeCmd() };
  const a = await readCodex(cfg, NOW);
  // a broken command inside the window is never spawned
  cfg.codexCmd = { file: '/nonexistent/codex', args: [] };
  const b = await readCodex(cfg, NOW + POLL_MS - 1);
  assert.equal(b.at, a.at); assert.equal(b.stale, false);
  const c = await readCodex(cfg, NOW + POLL_MS + 1);
  assert.equal(c.stale, true);
});

test('codex: failure keeps the last good value as stale with an error', async () => {
  const cfg = { codexCmd: fakeCmd() };
  await readCodex(cfg, NOW);
  cfg.codexCmd = { file: process.execPath, args: [FAKE] };
  const bad = await withMode('error', () => readCodex(cfg, NOW + POLL_MS + 1));
  assert.equal(bad.stale, true);
  assert.match(bad.error, /not signed in/);
  assert.deepEqual(bad.windows.map((w) => [w.name, w.usedPercent]), [['5h', 0], ['week', 32]]);
  const ok = await readCodex(cfg, NOW + POLL_MS + 2);   // a failure is retried at the next poll, not cached
  assert.equal(ok.stale, false); assert.equal(ok.error, undefined);
});

test('codex: no good value yet and a failure -> empty windows, stale, error', async () => {
  for (const [mode, re] of [['die', /exited/], ['error', /not signed in/]]) {
    const r = await withMode(mode, () => readCodex({ codexCmd: fakeCmd() }, NOW));
    assert.deepEqual(r.windows, []); assert.equal(r.stale, true); assert.match(r.error, re);
  }
  const miss = await readCodex({ codexCmd: { file: '/nonexistent/codex', args: [] } }, NOW);
  assert.equal(miss.stale, true); assert.ok(miss.error);
});

test('codex: a hanging app-server is given up on at the timeout', async () => {
  const t0 = Date.now();
  await assert.rejects(withMode('hang', () => askCodex(fakeCmd(), { timeoutMs: 300 })), /timed out/);
  assert.ok(Date.now() - t0 < 5000);
});

// ---- MiniMax ----
const MM_NOW = 1791070000 * 1000;   // inside the synthetic 5h window
const body = (over = {}) => ({ model_remains: [
  { model_name: 'general', end_time: 1791072000000, weekly_end_time: 1791158400000, current_interval_status: 1, current_interval_remaining_percent: 98, current_weekly_status: 3, current_weekly_remaining_percent: 100, ...over },
  { model_name: 'video', current_interval_status: 3 }], base_resp: { status_code: 0, status_msg: 'success' } });
const jres = (b, status = 200) => ({ ok: status < 400, status, json: async () => b });
const TOKEN = 'synthetic-token-for-tests';
// fetch stub: quota URL answers `quotaBody`; the account calls answer a synthetic workspace
function mockFetch({ quotaBody = body(), quotaStatus = 200, calls = [] } = {}) {
  const f = async (url, init) => {
    const u = String(url);
    calls.push({ url: u.split('?')[0], method: init.method, auth: init.headers.Authorization });
    if (u.includes('/coding_plan/remains')) return jres(quotaBody, quotaStatus);
    throw new Error(`unexpected ${u}`);
  };
  f.calls = calls;
  return f;
}
const mmCfg = (fetchFn, login = async () => ({ accessToken: TOKEN, expiresAtMs: MM_NOW + 3600e3 })) => ({ fetch: fetchFn, minimaxLogin: login });

test('minimax: parses 5h percent and unlimited weekly; one plain GET, nothing else', async () => {
  const f = mockFetch();
  const m = await readMinimax(mmCfg(f), MM_NOW);
  assert.equal(m.stale, false);
  assert.deepEqual(m.windows, [
    { name: '5h', usedPercent: 2, resetsAt: 1791072000 },
    { name: 'week', usedPercent: null, resetsAt: 1791158400, unlimited: true }]);
  assert.equal(f.calls.length, 1, 'only the remains call (no signed plan-info calls)');
  const q = f.calls.find((c) => c.url.endsWith('/coding_plan/remains'));
  assert.equal(q.method, 'GET');
  assert.ok(f.calls.every((c) => c.url.startsWith('https://')));
});

test('minimax: a limited weekly window becomes 100 - remaining', () => {
  const [h, w] = parseMinimaxRemains(body({ current_weekly_status: 1, current_weekly_remaining_percent: 40 }));
  assert.equal(h.usedPercent, 2); assert.equal(w.usedPercent, 60); assert.equal(w.unlimited, undefined);
  const [, w2] = parseMinimaxRemains(body({ current_weekly_status: 1, current_weekly_remaining_percent: undefined, current_weekly_total_count: 200, current_weekly_usage_count: 50 }));
  assert.equal(w2.usedPercent, 25);
  assert.throws(() => parseMinimaxRemains({ base_resp: { status_code: 1004 } }), /status 1004/);
  assert.throws(() => parseMinimaxRemains({ model_remains: [] }), /no model_remains/);
});

test('minimax: an unlimited weekly window stays unlimited after its reset time passes', async () => {
  const m = await readMinimax(mmCfg(mockFetch(), async () => ({ accessToken: TOKEN, expiresAtMs: null })), 1791200000 * 1000);
  const wk = m.windows.find((w) => w.name === 'week');
  assert.equal(wk.unlimited, true); assert.equal(wk.usedPercent, null); assert.equal(wk.expired, undefined);
});

test('minimax: an expired login is reported without any request', async () => {
  const f = mockFetch();
  const m = await readMinimax(mmCfg(f, async () => ({ accessToken: TOKEN, expiresAtMs: MM_NOW - 1 })), MM_NOW);
  assert.equal(m.stale, true); assert.equal(m.error, 'mcode login expired — open mcode once');
  assert.deepEqual(m.windows, []);
  assert.equal(f.calls.length, 0);
  const none = await readMinimax(mmCfg(f, async () => null), MM_NOW);
  assert.equal(none.error, 'mcode login expired — open mcode once');
});

test('minimax: an expired access token with a valid refresh token refreshes through mcode and loads windows', async () => {
  let reads = 0, refreshCalls = 0;
  const login = async () => {
    reads++;
    return reads === 1
      ? { accessToken: 'synthetic-old-token', expiresAtMs: MM_NOW - 1, hasRefresh: true }
      : { accessToken: 'synthetic-new-token', expiresAtMs: MM_NOW + 3600e3, hasRefresh: true };
  };
  const cfg = { fetch: mockFetch(), minimaxLogin: login, minimaxRefresh: async () => { refreshCalls++; return true; } };
  const m = await readMinimax(cfg, MM_NOW);
  assert.equal(m.stale, false);
  assert.equal(m.error, undefined);
  assert.equal(m.windows[0].usedPercent, 2);
  assert.equal(refreshCalls, 1);
  assert.equal(reads, 2);
});

test('minimax: HTTP 401 with a refresh token rotates once and retries instead of reporting login expired', async () => {
  let rotated = false, refreshCalls = 0, calls = 0;
  const login = async () => ({ accessToken: rotated ? 'synthetic-new-token' : 'synthetic-old-token', expiresAtMs: MM_NOW + 3600e3, hasRefresh: true });
  const fetchFn = async (url, init) => {
    calls++;
    if (!String(url).includes('/coding_plan/remains')) throw new Error(`unexpected ${url}`);
    if (!rotated) return jres({}, 401);
    assert.equal(init.headers.Authorization, 'Bearer synthetic-new-token');
    return jres(body());
  };
  const cfg = { fetch: fetchFn, minimaxLogin: login, minimaxRefresh: async () => { refreshCalls++; rotated = true; return true; } };
  const m = await readMinimax(cfg, MM_NOW);
  assert.equal(m.stale, false);
  assert.equal(m.error, undefined);
  assert.equal(m.windows[0].usedPercent, 2);
  assert.equal(refreshCalls, 1);
  assert.equal(calls, 2);
});

test('minimax: a missing or unreadable auth file reads as login expired, not ENOENT', async () => {
  const f = mockFetch();
  const missing = await readMinimax({ fetch: f, minimaxAuthFile: path.join(tmp('mm-missing-'), 'auth.json') }, MM_NOW);
  assert.equal(missing.stale, true);
  assert.equal(missing.error, 'mcode login expired — open mcode once');
  assert.equal(f.calls.length, 0);
});

test('minimax: a failed refresh with a stored refresh token is not labelled login expired', async () => {
  const f = mockFetch();
  const cfg = { fetch: f, minimaxLogin: async () => ({ accessToken: TOKEN, expiresAtMs: MM_NOW - 1, hasRefresh: true }), minimaxRefresh: async () => false };
  const m = await readMinimax(cfg, MM_NOW);
  assert.equal(m.stale, true);
  assert.equal(m.error, 'mcode auth refresh failed — open mcode once');
  assert.doesNotMatch(m.error, /login expired/);
  assert.equal(f.calls.length, 0);
});

test('minimax: a fresh token rejected with 401 after rotation is reported expired', async () => {
  let rotated = false, calls = 0;
  const fetchFn = async (url) => { calls++; if (!String(url).includes('/coding_plan/remains')) throw new Error(`unexpected ${url}`); return jres({}, 401); };
  const cfg = { fetch: fetchFn, minimaxLogin: async () => ({ accessToken: rotated ? 'synthetic-new-token' : 'synthetic-old-token', expiresAtMs: MM_NOW + 3600e3, hasRefresh: true }), minimaxRefresh: async () => { rotated = true; return true; } };
  const m = await readMinimax(cfg, MM_NOW);
  assert.equal(m.stale, true);
  assert.equal(m.error, 'mcode login expired — open mcode once');
  assert.equal(calls, 2);
});

test('minimax login reader exposes refresh presence but never the refresh token value', async () => {
  const dir = tmp('mm-login-');
  const file = path.join(dir, 'auth.json');
  fs.writeFileSync(file, JSON.stringify({ records: { 'com.minimax.mcode.oauth.prod.en.abc': {
    accessToken: 'synthetic-token-for-tests', refreshToken: 'synthetic-refresh-for-tests', expiresAtMs: 123 } } }));
  const l = await readMinimaxLogin(file);
  assert.equal(l.accessToken, 'synthetic-token-for-tests');
  assert.equal(l.expiresAtMs, 123);
  assert.equal(l.hasRefresh, true);
  assert.equal('refreshToken' in l, false);
  assert.ok(!JSON.stringify(l).includes('synthetic-refresh-for-tests'));
});

test('minimax: HTTP 401 and network errors keep the last good value as stale', async () => {
  const cfg = mmCfg(mockFetch());
  await readMinimax(cfg, MM_NOW);
  cfg.fetch = mockFetch({ quotaStatus: 401 });
  const a = await readMinimax(cfg, MM_NOW + POLL_MS + 1);
  assert.equal(a.stale, true); assert.match(a.error, /mcode login expired/);
  assert.equal(a.windows[0].usedPercent, 2);
  cfg.fetch = async () => { throw new Error('ENETDOWN'); };
  const b = await readMinimax(cfg, MM_NOW + POLL_MS + 2);
  assert.equal(b.stale, true); assert.match(b.error, /ENETDOWN/);
});



test('minimax: the token never ends up in the reading', async () => {
  const m = await readMinimax(mmCfg(mockFetch()), MM_NOW);
  assert.ok(!JSON.stringify(m).includes(TOKEN));
});

// scripts/orchestrator-failover has no other source for the standby's headroom: this snapshot is what it reads.
test('minimax: a fresh reading is mirrored to disk; a failed one never re-stamps it', async () => {
  const dir = tmp('mm-snap-');
  const file = path.join(dir, 'sub', 'minimax-rate-limits.json');
  const cfg = { ...mmCfg(mockFetch()), minimaxFile: file };
  await readMinimax(cfg, MM_NOW);
  const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(snap.at, MM_NOW);
  assert.deepEqual(snap.rate_limits, {
    five_hour: { used_percentage: 2, resets_at: 1791072000 },
    seven_day: { used_percentage: 0, resets_at: 1791158400 } });   // an unlimited week imposes no limit
  assert.deepEqual(fs.readdirSync(path.join(dir, 'sub')), ['minimax-rate-limits.json'], 'no temp file left behind');
  cfg.fetch = mockFetch({ quotaStatus: 401 });
  await readMinimax(cfg, MM_NOW + POLL_MS + 1);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).at, MM_NOW, 'the old value keeps its old timestamp, so it reads back as stale');
});

// The standby's own file is the only source for its headroom: a window we could not parse must read back as
// "unknown" (present but unusable), never as 0 % headroom.
test('minimax: a weekly window we could not parse is mirrored as present but unusable, not left out', async () => {
  const dir = tmp('mm-unknown-');
  const file = path.join(dir, 'minimax-rate-limits.json');
  const unreadable = body({ current_weekly_status: 1, current_weekly_remaining_percent: undefined, current_weekly_total_count: 0, current_weekly_usage_count: 0 });
  const cfg = { ...mmCfg(mockFetch({ quotaBody: unreadable })), minimaxFile: file };
  const m = await readMinimax(cfg, MM_NOW);
  assert.equal(m.windows.find((w) => w.name === 'week').usedPercent, null, 'the reading does not know the weekly usage');
  const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok('seven_day' in snap.rate_limits, 'the weekly window is not left out: an absent window reads as 0 %');
  assert.equal(snap.rate_limits.seven_day.used_percentage, null, 'present but unusable: unknown, not headroom');
  assert.deepEqual(snap.rate_limits.five_hour, { used_percentage: 2, resets_at: 1791072000 });
});

test('a MiniMax snapshot write failure never disturbs the poll', async () => {
  const dir = tmp('mm-nowrite-');
  const blocker = path.join(dir, 'a-file'); fs.writeFileSync(blocker, 'not a directory');
  const m = await readMinimax({ ...mmCfg(mockFetch()), minimaxFile: path.join(blocker, 'quota.json') }, MM_NOW);
  assert.equal(m.stale, false);
  assert.equal(m.windows[0].usedPercent, 2);
});

// ---- OpenCode Go ----
const OC_NOW = Date.parse('2026-11-21T12:00:00.000Z');
const ocBody = (over = {}) => ({ usage: {
  rolling: { status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
  weekly: { status: 'rate-limited', percent: 100, resetsAt: '2026-11-23T00:00:00.000Z' },
  monthly: { status: 'ok', percent: 50, resetsAt: '2026-12-01T00:00:00.000Z' },
  ...over } });
const OC_KEY = 'synthetic-opencode-go-key';
// fetch stub: the usage URL answers `usageBody`; anything else is unexpected
function ocFetch({ usageBody = ocBody(), usageStatus = 200, calls = [] } = {}) {
  const f = async (url, init) => {
    const u = String(url);
    calls.push({ url: u.split('?')[0], method: init.method, auth: init.headers.Authorization });
    if (u.includes('/inference/go/v1/usage')) return jres(usageBody, usageStatus);
    throw new Error(`unexpected ${u}`);
  };
  f.calls = calls;
  return f;
}
const ocCfg = (fetchFn, login = async () => ({ key: OC_KEY })) => ({ fetch: fetchFn, opencodeLogin: login });

test('opencode: parses rolling/weekly/monthly into 5h/week/month with epoch resets', () => {
  const w = parseOpencodeUsage(ocBody(), OC_NOW);
  assert.deepEqual(w, [
    { name: '5h', usedPercent: 30, resetsAt: Math.round(Date.parse('2026-11-21T15:00:00.000Z') / 1000) },
    { name: 'week', usedPercent: 100, resetsAt: Math.round(Date.parse('2026-11-23T00:00:00.000Z') / 1000) },
    { name: 'month', usedPercent: 50, resetsAt: Math.round(Date.parse('2026-12-01T00:00:00.000Z') / 1000) }]);
  assert.throws(() => parseOpencodeUsage({}, OC_NOW), /no usage/);
  assert.throws(() => parseOpencodeUsage({ usage: {} }, OC_NOW), /no usage windows/);
});

test('opencode: one bearer GET, the 5h window included; the key never ends up in the reading', async () => {
  const f = ocFetch();
  const o = await readOpenCode(ocCfg(f), OC_NOW);
  assert.equal(o.stale, false);
  assert.equal(o.source, 'opencode go /usage');
  assert.deepEqual(o.windows.map((w) => w.name), ['5h', 'week', 'month']);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].method, 'GET');
  assert.equal(f.calls[0].auth, `Bearer ${OC_KEY}`);
  assert.ok(!JSON.stringify(o).includes(OC_KEY));
});

test('opencode: a passed 5h reset reads as 0 / expired', async () => {
  const o = await readOpenCode(ocCfg(ocFetch()), Date.parse('2026-11-21T16:00:00.000Z'));
  const h = o.windows.find((w) => w.name === '5h');
  assert.equal(h.usedPercent, 0); assert.equal(h.expired, true);
});

test('opencode: no key falls back to the status-line file, else reports how to fix it', async () => {
  const dir = tmp('oc-nokey-');
  const file = path.join(dir, 'opencode-rate-limits.json');
  fs.writeFileSync(file, JSON.stringify({ rate_limits: { weekly: { used_percentage: 12, resets_at: 1791158400 }, monthly: { used_percentage: 3, resets_at: 1795000000 } } }));
  const viaFile = await readOpenCode({ opencodeFile: file, opencodeLogin: async () => null }, MM_NOW);
  assert.equal(viaFile.source, 'status-line hook');
  assert.deepEqual(viaFile.windows.map((w) => [w.name, w.usedPercent]), [['week', 12], ['month', 3]]);
  const none = await readOpenCode({ opencodeLogin: async () => null }, MM_NOW);
  assert.equal(none.stale, true);
  assert.match(none.error, /no OpenCode Go key/);
});

test('opencode: a rejected key keeps the last good value as stale', async () => {
  const cfg = ocCfg(ocFetch());
  await readOpenCode(cfg, OC_NOW);
  cfg.fetch = ocFetch({ usageStatus: 401 });
  const bad = await readOpenCode(cfg, OC_NOW + POLL_MS + 1);
  assert.equal(bad.stale, true);
  assert.match(bad.error, /key rejected/);
  assert.deepEqual(bad.windows.map((w) => w.name), ['5h', 'week', 'month']);
});

test('createQuota polls all three plans; claude stays file-based', async () => {
  const cfg = { codexCmd: fakeCmd(), ...mmCfg(mockFetch()), claudeFile: '/nonexistent/claude.json', now: () => MM_NOW };
  const q = createQuota({ cfg });
  const v = await q.poll();
  assert.deepEqual(v.plans.map((p) => p.plan), ['codex', 'claude', 'opencode', 'minimax']);
  assert.equal(v.plans[0].windows[1].usedPercent, 32);
  assert.equal(v.plans[3].windows[1].unlimited, true);
});
