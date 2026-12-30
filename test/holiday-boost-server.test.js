// Real server.js wiring for holidayBoost over HTTP: settings API validation/persistence, Claude account
// settings view, session account routing (createSession) and the Discovery budget endpoint.
// Temp state/HOME/private tmux socket; synthetic values only.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { waitServer } from './helpers/wait-server.js';
import { dashboardHeaders } from './helpers/dashboard.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const TMP = hasTmux ? fs.realpathSync(makeTmp('holiday-srv-')) : null;
const SOCK = `holiday-srv-${randomBytes(4).toString('hex')}`;
const REAL_TMUX = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';
const TMUX_WRAPPER = hasTmux ? path.join(TMP, 'tmux-wrapper.sh') : null;
const children = new Set();
if (hasTmux) {
  reapTmuxWhenGone(SOCK);
  fs.writeFileSync(TMUX_WRAPPER, `#!/bin/sh\nexec ${REAL_TMUX} -L ${SOCK} "$@"\n`, { mode: 0o755 });
}
after(() => {
  for (const c of children) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
  if (!hasTmux) return;
  try { execFileSync(REAL_TMUX, ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* no server */ }
  fs.rmSync(path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, SOCK), { force: true });
  fs.rmSync(TMP, { recursive: true, force: true });
});
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function boot() {
  const port = await freePort();
  const id = randomBytes(3).toString('hex');
  const state = path.join(TMP, `state-${id}`), home = path.join(TMP, `home-${id}`), out = path.join(TMP, `out-${id}`);
  fs.mkdirSync(state, { recursive: true }); fs.mkdirSync(out, { recursive: true }); fs.mkdirSync(home, { recursive: true });
  const accounts = [{ id: 'default', label: 'Claude Max' }];
  for (const n of ['team1', 'team2']) {
    const d = path.join(home, '.claude-accounts', n);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, '.credentials.json'), '{}');
    accounts.push({ id: n, label: `Claude ${n}`, configDir: d });
  }
  const cfgFile = path.join(state, 'claude-accounts.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ auto: true, autoSwapSessions: true, active: 'default', accounts, marks: {}, earlyAlerted: false, reserveForOwner: ['default'] }));
  const fake = path.join(TMP, `fake-claude-${id}.sh`);
  const logFile = path.join(out, 'claude.log');
  fs.writeFileSync(fake, `#!/bin/sh\nprintf 'account=%s config=%s args=%s\\n' "\${GHOSTY_CLAUDE_ACCOUNT-}" "\${CLAUDE_CONFIG_DIR-}" "$*" >> ${logFile}\nexec sleep 3000\n`, { mode: 0o755 });
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_SESSION_CAP: 'off', GHOSTY_STATE_DIR: state,
    TMUX_BIN: TMUX_WRAPPER, TLS_KEY: path.join(TMP, 'none.pem'), TLS_CERT: path.join(TMP, 'none.pem'), AGENT_CMD_CLAUDE: fake };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  let log = '';
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  const api = async (method, p, body, owner = false) => {
    const headers = { ...(owner ? dashboardHeaders(base) : { 'user-agent': 'curl/8.5.0' }), ...(body ? { 'content-type': 'application/json' } : {}) };
    const r = await fetch(`${base}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  await waitServer(base, () => log, { child });
  const lineFor = async (name) => {
    for (let i = 0; i < 80; i++) {
      if (fs.existsSync(logFile)) {
        const re = new RegExp(`(?:^|[\\s'])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[\\s']|$)`);
        const hit = fs.readFileSync(logFile, 'utf8').split('\n').find((l) => re.test(l));
        if (hit) return hit;
      }
      await sleep(100);
    }
    return null;
  };
  return { api, home, state, cfgFile, accounts, lineFor, log: () => log };
}

const writeDefaultRate = (state, { five = 20, week = 30, at = Date.now(), stale = false } = {}) => {
  const now = Date.now();
  fs.writeFileSync(path.join(state, 'claude-rate-limits.json'), JSON.stringify({
    at: stale ? now - 16 * 60e3 : at,
    rate_limits: {
      five_hour: { used_percentage: five, resets_at: Math.floor(now / 1000) + 3600 },
      seven_day: { used_percentage: week, resets_at: Math.floor(now / 1000) + 7 * 86400 },
    },
  }));
};

test('server HTTP: holidayBoost settings persist, GET views expose effective state, session routing and Discovery budget honor it', { skip: !hasTmux && 'no tmux' }, async () => {
  const s = await boot();
  const BOOST = { until: '2099-01-01T00:00:00Z', weekMax: 60, fiveHourMax: 50, dailyCap: 4 };

  // settings API validation and persistence; reserveForOwner stays intact
  let r = await s.api('POST', '/api/claude-accounts/settings', { holidayBoost: { ...BOOST, dailyCap: 5 } }, true);
  assert.equal(r.status, 400);
  r = await s.api('POST', '/api/claude-accounts/settings', { holidayBoost: { until: BOOST.until, weekMax: 60 } }, true);
  assert.equal(r.status, 400);
  r = await s.api('POST', '/api/claude-accounts/settings', { holidayBoost: BOOST }, true);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.holidayBoost.active, true);
  assert.equal(r.body.holidayBoost.until, BOOST.until);
  assert.equal(r.body.holidayBoost.weekMax, 60);
  assert.equal(r.body.holidayBoost.fiveHourMax, 50);
  assert.equal(r.body.holidayBoost.dailyCap, 4);
  assert.deepEqual(r.body.reserveForOwner, ['default']);
  let saved = JSON.parse(fs.readFileSync(s.cfgFile, 'utf8'));
  assert.deepEqual(saved.holidayBoost, BOOST);
  assert.deepEqual(saved.reserveForOwner, ['default']);
  // partial settings update preserves holidayBoost
  r = await s.api('POST', '/api/claude-accounts/settings', { autoSwapSessions: false }, true);
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(s.cfgFile, 'utf8')).holidayBoost, BOOST);

  // If no fresh usage exists, default cannot be used (fail closed) -> normal account
  r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'hb-stale', agent: 'claude', cwd: s.home }, false);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.claudeAccount, 'team1');

  // fresh synthetic reading below both guards: default ranks first for non-owner background session
  writeDefaultRate(s.state, { five: 20, week: 30 });
  r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'hb-default', agent: 'claude', cwd: s.home }, false);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.claudeAccount, 'default');
  assert.ok(await s.lineFor('hb-default'));
  assert.match(await s.lineFor('hb-default'), /^account= config= /);

  // GET /api/claude-accounts exposes readable effective boost state
  r = await s.api('GET', '/api/claude-accounts', null, true);
  assert.equal(r.status, 200);
  assert.equal(r.body.holidayBoost.active, true);
  assert.equal(r.body.holidayBoost.defaultWeekPct, 30);
  assert.equal(r.body.holidayBoost.defaultFiveHourPct, 20);
  assert.equal(r.body.holidayBoost.defaultEligible, true);
  assert.deepEqual(r.body.reserveForOwner, ['default']);

  // GET /api/discovery/budget exposes effective cap and boost state
  r = await s.api('GET', '/api/discovery/budget', null, true);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.effectiveDailyCap, 4);
  assert.equal(r.body.holidayBoost.active, true);
  assert.equal(r.body.holidayBoost.defaultEligible, true);
  assert.equal(r.body.holidayBoost.until, BOOST.until);
  assert.equal(r.body.holidayBoost.weekMax, 60);
  assert.equal(r.body.holidayBoost.fiveHourMax, 50);
  assert.equal(r.body.fillOrder[0].seat, 'claude:default');

  // week >= 60: default skipped for non-owner session, explicit request refused, owner unchanged
  writeDefaultRate(s.state, { five: 20, week: 60 });
  r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'hb-week', agent: 'claude', cwd: s.home }, false);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.claudeAccount, 'team1');
  r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'hb-exp', agent: 'claude', cwd: s.home, claudeAccount: 'default' }, false);
  assert.equal(r.status, 403);
  assert.match(r.body.error, /reserved for the owner/);
  r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'hb-owner', agent: 'claude', cwd: s.home, claudeAccount: 'default' }, true);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.claudeAccount, 'default');

  // 5h >= 50: same guard
  writeDefaultRate(s.state, { five: 50, week: 10 });
  r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'hb-5h', agent: 'claude', cwd: s.home }, false);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.claudeAccount, 'team1');

  // after expiry: normal behavior (default reserved) even with low usage
  writeDefaultRate(s.state, { five: 10, week: 10 });
  const EXPIRED = { ...BOOST, until: '2000-01-01T00:00:00Z' };
  r = await s.api('POST', '/api/claude-accounts/settings', { holidayBoost: EXPIRED }, true);
  assert.equal(r.status, 200);
  assert.equal(r.body.holidayBoost.active, false);
  r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'hb-after', agent: 'claude', cwd: s.home }, false);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.claudeAccount, 'team1');
  r = await s.api('GET', '/api/discovery/budget', null, true);
  assert.equal(r.body.effectiveDailyCap, 2);
  assert.equal(r.body.holidayBoost.active, false);
  assert.equal(r.body.fillOrder.some((x) => x.seat === 'claude:default'), false);
});
