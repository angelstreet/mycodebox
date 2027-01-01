// Boss cover: auth, heartbeats and grace, out of usage, modes, ledger, daily report, seats, shadow vs takeover side effects,
// and the routes on the real server.js. Placeholders only (public repo).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { createBossCover, dailyReport, eligibleSeats, jobWindow, keepRuns, parisTime, loadBossToken } from '../boss-cover.js';
import { createBossCoverRoutes } from '../boss-cover-routes.js';
import { createSeatQuestion, createBossDispatch, subscriptionEnv, seatAccount, minimaxSeat, parseClaudeJson } from '../boss-cover-host.js';
import { buildRegistry } from '../unified-seats.js';
import { bannerText, modelLabel } from '../public/boss-cover.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'boss-'.repeat(6);
const OTHER = 'owner-'.repeat(6);
const START = Date.parse('2026-06-03T10:00:00Z');   // a Wednesday, 12:00 in Paris

const win = (pct) => [{ name: '5h', usedPercent: pct }, { name: 'week', usedPercent: pct }];
const quotaOf = (...plans) => ({ plans: plans.map((plan) => ({ plan, windows: win(10) })) });
const accounts = (...ids) => ({ accounts: ids.map((id) => ({ id, at: START, windows: win(10) })) });

function cover(o = {}) {
  const stateDir = tmp('boss-');
  const clock = { t: START };
  const calls = { notify: [], park: [], dispatch: [] };
  const c = createBossCover({
    stateDir, env: {}, token: TOKEN, now: () => clock.t,
    quota: () => quotaOf('minimax', 'codex'),
    claudeAccounts: () => accounts('team1'),
    sessions: {
      rows: () => ['work', 'mine-O', 'owned'].map((name) => ({ name, state: 'done', statusKind: 'done', idleSince: START - 3600e3 * 5, starter: 'lane', ownerStarted: name === 'owned' })),
      isOwner: (n) => n === 'owned', parkConfig: () => ({ idleMin: 45 }), park: async (n) => { calls.park.push(n); },
    },
    dispatch: async (d) => { calls.dispatch.push(d); return {}; },
    notify: async (item) => { calls.notify.push(item); },
    log: () => {},
    ...o,
  });
  return { c, clock, calls, stateDir };
}

test('token: injected, env or file; a short or missing one is no token; never created', () => {
  const stateDir = tmp('boss-tok-');
  assert.equal(loadBossToken({ stateDir, env: {} }), null);
  assert.equal(fs.existsSync(path.join(stateDir, 'secrets')), false);
  assert.equal(loadBossToken({ stateDir, env: { MYCODEBOX_BOSS_TOKEN: 'short' } }), null);
  assert.equal(loadBossToken({ stateDir, env: { MYCODEBOX_BOSS_TOKEN: TOKEN } }), TOKEN);
  fs.mkdirSync(path.join(stateDir, 'secrets'));
  fs.writeFileSync(path.join(stateDir, 'secrets', 'boss-token'), `${TOKEN}\n`);
  assert.equal(loadBossToken({ stateDir, env: {} }), TOKEN);
});

test('routes: Boss token or same-origin dashboard; wrong and owner tokens are refused; unconfigured is 503', async () => {
  const { c, stateDir } = cover();
  const none = createBossCover({ stateDir, env: {} });
  const serve = async (x) => {
    const routes = createBossCoverRoutes({ cover: x });
    const server = http.createServer((req, res) => routes.handle(req, res, new URL(req.url, 'http://x').pathname));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    after(() => server.close());
    return `127.0.0.1:${server.address().port}`;
  };
  const host = await serve(c);
  const call = (h, method, p, headers = {}, body) => fetch(`http://${h}/api/boss/${p}`, { method, headers: { connection: 'close', ...headers }, body: body && JSON.stringify(body) }).then((r) => r.status);
  const boss = { authorization: `Bearer ${TOKEN}` };
  const dash = { origin: `http://${host}` };
  const beat = { routine: 'daily-report', expectedEverySec: 86400 };
  assert.equal(await call(host, 'POST', 'heartbeat', boss, beat), 200);
  assert.equal(await call(host, 'POST', 'heartbeat', {}, beat), 401);
  assert.equal(await call(host, 'POST', 'heartbeat', dash, beat), 401);   // the dashboard cannot fake Boss
  for (const h of [{ authorization: `Bearer ${OTHER}` }, { authorization: 'Basic abc' }]) {
    assert.equal(await call(host, 'GET', 'status', h), 401);
    assert.equal(await call(host, 'POST', 'mode', { ...h, ...dash }, { hermesCover: 'off' }), 401);
  }
  assert.equal(await call(host, 'GET', 'status'), 200);
  assert.equal(await call(host, 'POST', 'mode', dash, { hermesCover: 'takeover' }), 200);
  assert.equal(await call(host, 'POST', 'mode', {}, { hermesCover: 'off' }), 403);
  assert.equal(await call(host, 'POST', 'mode', { origin: 'https://example.invalid' }, { hermesCover: 'off' }), 403);
  assert.equal(await call(host, 'POST', 'mode', boss, { hermesCover: 'nonsense' }), 400);
  assert.equal(await call(host, 'POST', 'run', boss, { job: 'nope' }), 400);
  const bare = await serve(none);
  assert.equal(await call(bare, 'GET', 'status', boss), 503);
  assert.equal(await call(bare, 'POST', 'heartbeat', boss, beat), 503);
});

test('heartbeat, grace and out of usage drive overdue and covering', async () => {
  let grok = null;
  const { c, clock } = cover({ grokbot: async () => grok });
  c.heartbeat({ routine: 'daily-report', expectedEverySec: 3600 });
  let s = await c.status();
  assert.equal(s.mode, 'shadow');
  assert.equal(s.graceSec, 1800);
  clock.t = START + (3600 + 1800) * 1000;
  assert.equal((await c.status()).routines[0].overdue, false);
  clock.t += 1000;
  s = await c.status();
  assert.equal(s.routines[0].overdue, true);
  assert.equal(s.covering, false);   // shadow never covers
  s = await c.setMode({ hermesCover: 'takeover' });
  assert.equal(s.covering, true);
  assert.equal(s.coveringSince, new Date(clock.t).toISOString());
  c.heartbeat({ routine: 'daily-report', nextExpectedAt: new Date(clock.t + 60_000).toISOString() });
  assert.equal((await c.status()).covering, false);
  s = await c.setStatus({ outOfUsage: true, reason: 'limit', graceSec: 60 });
  assert.deepEqual([s.covering, s.outOfUsage, s.outOfUsageReason, s.graceSec], [true, true, 'limit', 60]);
  assert.match(bannerText(s), /^Hermes is covering for Boss since .+ — limit$/);
  s = await c.setStatus({ outOfUsage: false });
  assert.equal(s.covering, false);
  assert.equal(bannerText(s), '');
  grok = { weeklyLimitUsedPct: 100, additionalCreditsUsd: 0, resetsAt: new Date(clock.t + 86400e3).toISOString(), receivedAt: new Date(clock.t).toISOString() };
  assert.equal((await c.status()).outOfUsage, true);
  grok = { ...grok, resetsAt: new Date(clock.t - 1000).toISOString() };
  assert.equal((await c.status()).outOfUsage, false);
});

test('ledger: reposting is idempotent, the schema is kept, the daily report is a table with totals', () => {
  const { c, stateDir } = cover();
  const e = { date: '2026-06-03', repo: 'demo', session: 's1', start: '2026-06-03T08:00:00Z', task: 'a | b', runner_model: 'm', wall_min: 4, tokens_in: 100, tokens_out: 20, tokens_cache_read: 5, tokens_total: 125, approved: true, verdict: 'ok', note: 'fine', custom_field: { x: 1 } };
  assert.equal(c.postLedger(e).added, 1);
  assert.deepEqual([c.postLedger([e]).added, c.postLedger({ entries: [{ ...e, status: 'done' }] }).updated], [0, 1]);
  c.postLedger({ id: 'given', date: '2026-06-02', repo: 'demo', task: 'old' });
  const got = c.getLedger({ date: '2026-06-03' });
  assert.equal(got.count, 1);
  assert.deepEqual(got.entries[0].custom_field, { x: 1 });
  assert.equal(got.entries[0].status, 'done');
  assert.equal(c.getLedger({ limit: '1' }).entries[0].id, 'given');
  assert.throws(() => c.postLedger({ task: 'no identity' }), /needs an id/);
  assert.throws(() => c.getLedger({ date: 'today' }), /YYYY-MM-DD/);
  const report = dailyReport(c.getLedger().entries, '2026-06-03');
  assert.match(report.text, /\| Repo \| Task \| Runner \| Min \| Tokens in\+out \| Cache read \| Quality \| Reviewer \| Verdict and reason \|/);
  assert.match(report.text, /\| demo \| a \\\| b \| m \| 4 \| 120 \| 5 \| — \| — \| ok: fine \|/);
  assert.deepEqual(report.summary, { runs: 1, approvedOrMerged: 1, totalTokens: 125 });
  // a broken file is never overwritten
  fs.writeFileSync(path.join(stateDir, 'boss-ledger.json'), '{broken');
  assert.throws(() => c.postLedger(e));
  assert.equal(fs.readFileSync(path.join(stateDir, 'boss-ledger.json'), 'utf8'), '{broken');
});

test('seats: fill order, subscriptions only, default only inside an active holiday boost', () => {
  const stateDir = tmp('boss-seat-');
  const quota = quotaOf('minimax', 'codex', 'opencode', 'openrouter', 'anthropic-api');
  const claudeAccounts = accounts('team1', 'team2', 'default');
  const seats = () => eligibleSeats({ quota, claudeAccounts, stateDir, now: START });
  const normal = ['minimax', 'codex', 'claude:team1', 'claude:team2'];
  assert.deepEqual(seats(), normal);
  const boost = (until) => fs.writeFileSync(path.join(stateDir, 'claude-accounts.json'), JSON.stringify({ holidayBoost: { until: new Date(until).toISOString(), weekMax: 80, fiveHourMax: 80 } }));
  boost(START + 1000);
  assert.deepEqual(seats(), ['claude:default', ...normal]);
  boost(START);   // expired at this very instant
  assert.deepEqual(seats(), normal);
});

test('schedule windows are Europe/Paris', () => {
  assert.deepEqual(parisTime(Date.parse('2026-06-03T17:00:00Z')), { date: '2026-06-03', hour: 19, minute: 0, weekday: true });
  assert.equal(jobWindow('daily-report', Date.parse('2026-06-03T16:59:00Z')).due, false);
  assert.equal(jobWindow('daily-report', Date.parse('2026-12-02T18:00:00Z')).due, true);   // winter: UTC+1
  assert.equal(jobWindow('alignment-question', Date.parse('2026-06-03T07:00:00Z')).due, true);
  assert.equal(jobWindow('alignment-question', Date.parse('2026-06-06T07:00:00Z')).due, false);   // Saturday
});

const item = { title: 'tidy', cwd: '/tmp/demo' };

test('shadow writes outputs only: no notification, no park, no launch', async () => {
  const { c, calls } = cover();
  c.addQueue({ ...item, id: 'q1' });
  await c.setStatus({ outOfUsage: true });
  for (const job of ['daily-report', 'alignment-question', 'session-monitor', 'bg-queue']) {
    const { run } = await c.runJob(job);
    assert.deepEqual([run.mode, run.seat, run.notified], ['shadow', 'minimax', false], job);
  }
  assert.deepEqual([calls.notify, calls.park, calls.dispatch], [[], [], []]);
  const s = await c.status();
  assert.match(s.recentOutputs['session-monitor'].shadow.output, /Would park: work$/);
  assert.match(s.recentOutputs['bg-queue'].shadow.output, /would start cloud on codex/);
  assert.match(s.recentOutputs['alignment-question'].shadow.output, /\(yes\/no\)$/);
  assert.equal(s.queue.itemsCount, 1);
});

test('takeover acts only when Boss cannot: parks non-owner sessions, dispatches once, notifies once per window', async () => {
  const { c, clock, calls } = cover();
  await c.setMode({ hermesCover: 'takeover' });
  c.addQueue({ ...item, id: 'q1' });
  assert.equal((await c.runJob('session-monitor')).run.mode, 'shadow');   // Boss is fine
  assert.deepEqual(calls.park, []);
  c.heartbeat({ routine: 'session-monitor', expectedEverySec: 60 });
  clock.t += 3600e3;
  assert.equal((await c.runJob('session-monitor')).run.mode, 'takeover');
  assert.deepEqual(calls.park, ['work']);   // never mine-O or the owner's
  assert.equal((await c.runJob('session-monitor', { force: false })).skipped, 'already ran in this window');
  await c.runJob('session-monitor', { force: true });
  assert.equal(calls.notify.length, 1);
  assert.equal((await c.runJob('bg-queue')).run.mode, 'shadow');   // its own routine is not overdue
  await c.setStatus({ outOfUsage: true });
  await c.runJob('bg-queue');
  await c.runJob('bg-queue', { force: true });
  assert.deepEqual(calls.dispatch.map((d) => [d.route, d.seat, d.name]), [['cloud', 'codex', 'boss-q1']]);
  await c.runJob('daily-report');
  await c.runJob('daily-report', { force: true });
  assert.equal(calls.notify.filter((n) => n.tag === 'boss-cover-daily-report').length, 1);
});

test('queue: paused, local cap, local reason and a failing start', async () => {
  let held = true, fails = 0;
  const { c, calls } = cover({ capState: () => ({ held, reasons: ['load 7 (cap 6)'] }), dispatch: async () => { fails++; throw new Error('no start'); } });
  await c.setMode({ hermesCover: 'takeover' });
  await c.setStatus({ outOfUsage: true });
  assert.throws(() => c.addQueue({ title: 'x' }), /cwd/);
  c.addQueue({ ...item, id: 'l1', local: true, localReason: 'needs this host' });
  c.pauseQueue(true);
  assert.match((await c.runJob('bg-queue')).run.output, /paused/);
  c.pauseQueue(false);
  assert.match((await c.runJob('bg-queue', { force: true })).run.output, /load 7/);
  assert.equal(fails, 0);
  held = false;
  for (let i = 0; i < 4; i++) await c.runJob('bg-queue', { force: true });
  assert.equal(fails, 3);
  assert.equal(c.getQueue().items[0].status, 'failed');
  assert.equal(calls.notify.length, 1);
});

test('off runs nothing; the scheduler tick starts only due jobs, once per window', async () => {
  const { c, clock } = cover();
  await c.setMode({ hermesCover: 'off' });
  assert.equal((await c.runJob('daily-report', { force: true })).skipped, 'off');
  await c.tick();
  assert.equal(c.runs().runs.length, 0);
  await c.setMode({ hermesCover: 'shadow' });
  await c.tick();
  await c.tick();
  assert.deepEqual(c.runs().runs.map((r) => r.job).sort(), ['alignment-question', 'bg-queue', 'session-monitor']);
  clock.t = Date.parse('2026-06-03T17:05:00Z');
  await c.tick();
  assert.equal(c.runs().runs.filter((r) => r.job === 'daily-report').length, 1);
});

test('the question comes from the first seat that can be asked, else from the local rule', async () => {
  const asked = [];
  const { c } = cover({ generate: async ({ seat }) => { asked.push(seat); return seat.startsWith('claude:') ? { text: 'Ship it today? (yes/no)', model: 'claude-haiku' } : null; } });
  const { run } = await c.runJob('alignment-question');
  assert.deepEqual([run.seat, run.generatedBy, run.output], ['claude:team1', 'model', 'Ship it today? (yes/no)']);
  assert.deepEqual(asked, ['minimax', 'claude:team1']);
  assert.equal(run.model, 'claude-haiku');
  const other = cover({ generate: async () => { throw new Error('down'); } });
  const local = (await other.c.runJob('alignment-question')).run;
  assert.deepEqual([local.generatedBy, local.model], ['local', null]);
});

test('repeated periodic outputs collapse, and never push another job out', () => {
  const report = { job: 'daily-report', mode: 'shadow', output: 'report' };
  let runs = [report];
  for (let i = 0; i < 500; i++) runs = keepRuns(runs, { job: 'bg-queue', mode: 'shadow', output: 'Queue is empty.' });
  assert.equal(runs.length, 2);
  for (let i = 0; i < 500; i++) runs = keepRuns(runs, { job: 'bg-queue', mode: 'shadow', output: `n${i}` });
  assert.equal(runs.length, 51);
  assert.equal(runs[0], report);
});

test('host side: plan logins only, no metered key in the child, no fallback to the default login', async () => {
  const env = subscriptionEnv({ id: 'team1', configDir: '/tmp/team1' }, { ANTHROPIC_API_KEY: 'x', ANTHROPIC_BASE_URL: 'y', PATH: '/bin' });
  assert.deepEqual([env.ANTHROPIC_API_KEY, env.ANTHROPIC_BASE_URL, env.CLAUDE_CONFIG_DIR], [undefined, undefined, '/tmp/team1']);
  assert.equal(seatAccount('claude:team1', [{ id: 'team1', configDir: null }]), null);
  assert.equal(await createSeatQuestion({ accounts: () => [], bin: () => 'claude' })({ seat: 'minimax', prompt: '' }), null);
  const started = [];
  const dispatch = createBossDispatch({ accounts: () => [{ id: 'team1', configDir: '/tmp/team1' }], createSession: async (input, opts) => started.push([input, opts]), claim: () => {} });
  await dispatch({ item: { ...item, prompt: 'p', localReason: 'r' }, route: 'local', seat: 'claude:team1', name: 'boss-q' });
  assert.deepEqual(started[0][0], { name: 'boss-q', agent: 'claude', cwd: '/tmp/demo', prompt: 'p', model: 'sonnet', claudeAccount: 'team1' });
  assert.equal(started[0][1].owner, false);
  await assert.rejects(dispatch({ item, route: 'local', seat: 'claude:team2', name: 'n' }), /no login/);
});

const registryOf = (seat = {}, { signedIn = true, enabled = true } = {}) => buildRegistry({
  config: { enabled, seats: { 'minimax:main': { enabled: true, ...seat } } }, credentialPresent: () => signedIn,
});
const signedInHome = () => {
  const home = tmp('boss-home-');
  const dir = path.join(home, '.minimax', 'auth', 'prod', 'en', 'mcode-public');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'auth-state.json'), '{"status":"authenticated"}');
  return home;
};
const reply = (result, model) => JSON.stringify({ is_error: false, result, modelUsage: { [model]: { outputTokens: 5 } } });

test('MiniMax seat: only the enabled, signed-in subscription that lists M3', () => {
  assert.equal(minimaxSeat(registryOf()).model, 'MiniMax-M3[1m]');
  for (const r of [registryOf({}, { enabled: false }), registryOf({}, { signedIn: false }), registryOf({ enabled: false }), registryOf({ models: ['MiniMax-M4'] }),
    registryOf({ billing: 'metered' }), registryOf({ baseUrl: 'https://gateway.example.invalid' }), null]) assert.ok(minimaxSeat(r).reason);
});

test('MiniMax M3 one-shot: pinned to M3 on its own credentials, no Claude login, temp files removed', async () => {
  const dir = tmp('boss-bin-');
  const fake = path.join(dir, 'claude');
  // stands in for claude: reports what it was given, as the JSON answer
  fs.writeFileSync(fake, `#!${process.execPath}
const fs = require('fs'), argv = process.argv.slice(2), at = (f) => argv[argv.indexOf(f) + 1];
const file = argv.includes('--settings') ? at('--settings') : null;
const seen = { argv, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(ANTHROPIC_|CLAUDE_)/.test(k))), settings: file && JSON.parse(fs.readFileSync(file, 'utf8')), settingsFile: file, stdin: fs.readFileSync(0, 'utf8') };
fs.writeFileSync(${JSON.stringify(path.join(dir, 'seen.json'))}, JSON.stringify(seen));
process.stdout.write(JSON.stringify({ is_error: false, result: '<think>hmm?</think>\\nGo? (yes/no)', modelUsage: { 'MiniMax-M3': { outputTokens: 3 } } }));
`, { mode: 0o755 });
  const base = { PATH: process.env.PATH, ANTHROPIC_API_KEY: 'x', ANTHROPIC_AUTH_TOKEN: 'y', ANTHROPIC_BASE_URL: 'z', CLAUDE_CODE_OAUTH_TOKEN: 'o', CLAUDE_CONFIG_DIR: '/tmp/claude-login', CLAUDE_CODE_USE_BEDROCK: '1' };
  const ask = createSeatQuestion({ accounts: () => [], bin: () => fake, registry: () => registryOf(), home: signedInHome(), base });
  assert.deepEqual(await ask({ seat: 'minimax', prompt: 'the facts' }), { text: 'Go? (yes/no)', model: 'MiniMax-M3' });
  const seen = JSON.parse(fs.readFileSync(path.join(dir, 'seen.json'), 'utf8'));
  for (const k of ['ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL']) assert.equal(seen.env[k], 'MiniMax-M3[1m]', k);
  assert.equal(seen.env.ANTHROPIC_BASE_URL, 'https://agent.minimax.io/mavis/api/v1/llm');
  assert.deepEqual([seen.env.ANTHROPIC_API_KEY, seen.env.ANTHROPIC_AUTH_TOKEN, seen.env.CLAUDE_CODE_OAUTH_TOKEN, seen.env.CLAUDE_CODE_USE_BEDROCK], [undefined, undefined, undefined, undefined]);
  assert.notEqual(seen.env.CLAUDE_CONFIG_DIR, '/tmp/claude-login');
  assert.match(seen.settings.apiKeyHelper, /mcode-token\.js/);
  assert.equal(fs.existsSync(seen.settingsFile), false);
  assert.equal(fs.existsSync(seen.env.CLAUDE_CONFIG_DIR), false);
  assert.equal(seen.stdin, 'the facts');
  assert.equal(seen.argv[seen.argv.indexOf('--model') + 1], 'MiniMax-M3[1m]');
  assert.equal(seen.argv[seen.argv.indexOf('--setting-sources') + 1], '');
  // the key-file executor, through the same builder: the key is read by the child shell
  const home = tmp('boss-key-');
  fs.mkdirSync(path.join(home, '.config', 'anthropic'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'anthropic', 'minimax.key'), 'placeholder-key', { mode: 0o600 });
  const keyed = () => registryOf({ executor: 'anthropic-compatible-key', credentialRef: 'anthropic-key:minimax', baseUrl: 'https://api.minimax.io/anthropic' });
  assert.equal((await createSeatQuestion({ accounts: () => [], bin: () => fake, registry: keyed, home, base })({ seat: 'minimax', prompt: '' })).model, 'MiniMax-M3');
  const withKey = JSON.parse(fs.readFileSync(path.join(dir, 'seen.json'), 'utf8'));
  assert.deepEqual([withKey.env.ANTHROPIC_AUTH_TOKEN, withKey.env.ANTHROPIC_MODEL, withKey.env.CLAUDE_CODE_OAUTH_TOKEN], ['placeholder-key', 'MiniMax-M3[1m]', undefined]);
  const off = createSeatQuestion({ accounts: () => [], bin: () => fake, registry: () => registryOf({}, { signedIn: false }) });
  assert.equal(await off({ seat: 'minimax', prompt: '' }), null);
});

test('another model than M3, an error or no JSON from the seat is a failure', async () => {
  for (const out of [reply('Go? (yes/no)', 'MiniMax-M4'), JSON.stringify({ is_error: true, result: 'no' }), 'plain text']) {
    const run = (file, args, o, cb) => ({ stdin: { end: () => cb(null, out) } });
    await assert.rejects(createSeatQuestion({ accounts: () => [], bin: () => 'claude', registry: () => registryOf(), home: signedInHome(), run })({ seat: 'minimax', prompt: '' }));
  }
  assert.equal(parseClaudeJson(reply('a <think>b</think> c?', 'm')).text, 'a  c?');
});

test('the question: MiniMax, Team1, Team2, then default only under an active holiday boost; the model is recorded', async () => {
  const asked = [];
  const o = { claudeAccounts: () => accounts('team1', 'team2', 'default'), generate: async ({ seat }) => { asked.push(seat); if (seat === 'minimax') throw new Error('down'); return { text: 'no question here', model: 'm' }; } };
  const { c, stateDir } = cover(o);
  await c.runJob('alignment-question');
  assert.deepEqual(asked.splice(0), ['minimax', 'claude:team1', 'claude:team2']);
  fs.writeFileSync(path.join(stateDir, 'claude-accounts.json'), JSON.stringify({ holidayBoost: { until: new Date(START + 1000).toISOString(), weekMax: 80, fiveHourMax: 80 } }));
  await c.runJob('alignment-question', { force: true });
  assert.deepEqual(asked.splice(0), ['minimax', 'claude:team1', 'claude:team2', 'claude:default']);
  const ok = cover({ generate: async () => ({ text: 'Go? (yes/no)', model: 'MiniMax-M3' }) });
  assert.equal((await ok.c.runJob('alignment-question')).run.model, 'MiniMax-M3');
  assert.equal(ok.c.runs().runs[0].model, 'MiniMax-M3');
  assert.equal((await ok.c.status()).recentOutputs['alignment-question'].shadow.model, 'MiniMax-M3');
  // a run stored before the field
  fs.writeFileSync(path.join(ok.stateDir, 'boss-cover-runs.json'), JSON.stringify({ runs: [{ id: 'old', job: 'bg-queue', mode: 'shadow', output: 'x' }] }));
  assert.equal(ok.c.runs().runs[0].model, null);
  assert.deepEqual([modelLabel({}), modelLabel({ model: null, planned: [{ model: 'MiniMax-M3[1m]' }] }), modelLabel({ model: 'm' })], ['no model', 'no model (planned: MiniMax-M3[1m])', 'm']);
});

test('queue: local starts M3, falls back when MiniMax is not ready; cloud takes Codex; each model is recorded', async () => {
  let ready = { model: 'MiniMax-M3[1m]' };
  const inputs = [], cloud = [];
  const dispatch = createBossDispatch({
    accounts: () => [{ id: 'team1', configDir: '/tmp/team1' }], claim: () => {},
    createSession: async (input) => { inputs.push(input); return { model: input.model }; },
    checkCodexCloudStart: (b) => ({ ok: true, ...b }), startCodexCloud: async (x) => { cloud.push(x); return { ok: true }; },
  });
  const { c, stateDir } = cover({ minimax: () => ready, dispatch, claudeAccounts: () => accounts('team1', 'default') });
  fs.writeFileSync(path.join(stateDir, 'claude-accounts.json'), JSON.stringify({ holidayBoost: { until: new Date(START + 1000).toISOString(), weekMax: 80, fiveHourMax: 80 } }));
  await c.setMode({ hermesCover: 'takeover' });
  await c.setStatus({ outOfUsage: true });
  const local = { ...item, local: true, localReason: 'needs this host' };
  c.addQueue({ ...local, id: 'l1' });
  c.addQueue({ ...item, id: 'c1' });
  const first = (await c.runJob('bg-queue')).run;
  assert.deepEqual([inputs[0].agent, inputs[0].model], ['minimax', 'MiniMax-M3[1m]']);
  assert.equal(cloud.length, 1);
  assert.deepEqual(first.items.map((i) => [i.seat, i.model]), [['minimax', 'MiniMax-M3[1m]'], ['codex', 'codex default']]);
  assert.equal(first.model, 'MiniMax-M3[1m], codex default');
  assert.equal(c.getQueue().items[0].model, 'MiniMax-M3[1m]');
  ready = { reason: 'not signed in' };
  c.addQueue({ ...local, id: 'l2' });
  c.addQueue({ ...local, id: 'l3', provider: 'minimax' });
  const second = (await c.runJob('bg-queue', { force: true })).run;
  assert.equal(inputs[1].agent, 'codex');
  assert.equal(inputs.length, 2);   // a named minimax item waits
  assert.match(second.output, /held, not signed in/);
});

const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();

test('server.js: the routes are wired, with the token from the state dir', { skip: !hasTmux && 'no tmux' }, async () => {
  const dir = fs.realpathSync(tmp('boss-srv-'));
  const sock = `boss-${randomBytes(4).toString('hex')}`;
  const realTmux = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';
  const wrapper = path.join(dir, 'tmux-wrapper.sh');
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${realTmux} -L ${sock} "$@"\n`, { mode: 0o755 });
  const port = await new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => res(p)); }); });
  const state = path.join(dir, 'state'), home = path.join(dir, 'home');
  fs.mkdirSync(path.join(state, 'secrets'), { recursive: true });
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(state, 'secrets', 'boss-token'), TOKEN, { mode: 0o600 });
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: wrapper, TLS_KEY: path.join(dir, 'none.pem'), TLS_CERT: path.join(dir, 'none.pem') } });
  after(() => { child.kill('SIGKILL'); try { execFileSync(realTmux, ['-L', sock, 'kill-server'], { stdio: 'ignore' }); } catch { /* no server */ } });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  await waitServer(base, () => log, { child });
  const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
  const post = async (p, body) => (await fetch(`${base}/api/boss/${p}`, { method: 'POST', headers, body: JSON.stringify(body) })).json();
  assert.equal((await post('heartbeat', { routine: 'bg-queue', expectedEverySec: 900 })).ok, true);
  assert.equal((await post('ledger', { date: '2026-06-03', repo: 'demo', session: 's' })).count, 1);
  assert.equal((await post('status', { outOfUsage: true })).outOfUsage, true);
  assert.equal((await post('mode', { hermesCover: 'shadow' })).mode, 'shadow');
  for (const job of ['daily-report', 'session-monitor', 'bg-queue']) assert.equal((await post('run', { job })).run.mode, 'shadow', job);
  assert.equal((await (await fetch(`${base}/api/boss/queue`)).json()).ok, true);
  assert.equal((await fetch(`${base}/api/boss/status`, { headers: { authorization: `Bearer ${OTHER}` } })).status, 401);
  assert.equal((await fetch(`${base}/boss-cover.js`)).status, 200);
});
