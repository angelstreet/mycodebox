// reserveForOwner (handovers/discovery-contract.md section 4): Claude accounts kept for the owner are never used by
// bot/manager/background callers. Temp state only; never the live claude-accounts.json.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { normalize, pickAccount, usableAccounts, accountsHealth, activeAccount, createClaudeAccounts, rateFile } from '../claude-accounts.js';
import { waitServer } from './helpers/wait-server.js';
import { dashboardHeaders } from './helpers/dashboard.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';
import { makeTmp, makeTmpAsync } from '../scripts/tmp-mark.js';

const NOW = 1_800_000_000_000;
const LIVE_SHAPE = {
  auto: true, autoSwapSessions: true, active: 'default',
  accounts: [{ id: 'default', label: 'Claude Max' }, { id: 'team1', label: 'Claude Team1' }, { id: 'team2', label: 'Claude Team2' }],
  marks: {}, earlyAlerted: false,
};

test('normalize and settings: reserveForOwner survives, validates ids, persists and is returned by view', async () => {
  const home = await makeTmpAsync('res-cfg-');
  try {
    const state = path.join(home, 'state');
    await fs.promises.mkdir(state, { recursive: true });
    const file = path.join(state, 'claude-accounts.json');
    // absent key: no reservation, existing config unchanged
    await fs.promises.writeFile(file, JSON.stringify(LIVE_SHAPE));
    let m = createClaudeAccounts({ file, stateDir: state, home, now: () => NOW });
    await m.refresh();
    assert.deepEqual(m.config().reserveForOwner, []);
    assert.deepEqual(m.config().accounts.map((a) => a.id), ['default', 'team1', 'team2']);
    assert.deepEqual(m.view().reserveForOwner, []);

    // explicit key, live config shape with the key added
    await fs.promises.writeFile(file, JSON.stringify({ ...LIVE_SHAPE, reserveForOwner: ['DEFAULT', 'default', 'ghost'] }));
    m = createClaudeAccounts({ file, stateDir: state, home, now: () => NOW });
    await m.refresh();
    assert.deepEqual(normalize(JSON.parse(await fs.promises.readFile(file, 'utf8')), home).reserveForOwner, ['default']);
    assert.deepEqual(m.view().reserveForOwner, ['default']);
    assert.deepEqual(m.view().accounts.map((a) => a.id), ['default', 'team1', 'team2'], 'existing accounts stay intact');

    let r = await m.set({ reserveForOwner: ['default'] });
    assert.deepEqual(r.reserveForOwner, ['default']);
    let saved = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    assert.deepEqual(saved.reserveForOwner, ['default']);
    assert.equal(saved.active, 'default');
    assert.deepEqual(saved.accounts.map((a) => a.id), ['default', 'team1', 'team2']);
    // a fresh manager reloads it from disk
    const reloaded = createClaudeAccounts({ file, stateDir: state, home, now: () => NOW });
    await reloaded.refresh();
    assert.deepEqual(reloaded.config().reserveForOwner, ['default']);

    await assert.rejects(m.set({ reserveForOwner: 'default' }), (e) => e.status === 400);
    await assert.rejects(m.set({ reserveForOwner: ['nope'] }), (e) => e.status === 404 && /no such account/.test(e.message));
    await assert.rejects(m.set({ reserveForOwner: ['team1', 3] }), (e) => e.status === 404);

    r = await m.set({ reserveForOwner: ['TEAM1', 'team1', 'team2'] });
    assert.deepEqual(r.reserveForOwner, ['team1', 'team2']);
    await m.remove('team1');
    assert.deepEqual(m.view().reserveForOwner, ['team2'], 'removing an account drops it from reserveForOwner');
    r = await m.set({ reserveForOwner: [] });
    assert.deepEqual(r.reserveForOwner, []);
    saved = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    assert.deepEqual(saved.reserveForOwner, []);
  } finally { await fs.promises.rm(home, { recursive: true, force: true }); }
});

test('pickAccount / nextFor: non-owner never gets a reserved account, owner keeps today\'s behaviour', async () => {
  const cfg = normalize({ ...LIVE_SHAPE, reserveForOwner: ['default'] }, '/h');
  assert.equal(pickAccount(cfg, {}, { owner: true }), 'default');
  assert.equal(pickAccount(cfg, {}, { owner: false }), 'team1');
  assert.equal(pickAccount(cfg, { team1: { exhausted: true } }, { owner: false }), 'team2');
  assert.equal(pickAccount(cfg, { team1: { exhausted: true } }, { exclude: ['team1'], owner: false }), 'team2');
  // all non-reserved exhausted: the "frees up first" fallback ignores the reserved default even when it has headroom
  assert.equal(pickAccount(cfg, { team1: { exhausted: true, reset: 30 }, team2: { exhausted: true, reset: 20 } }, { owner: false }), 'team2');
  assert.equal(pickAccount(cfg, { team1: { exhausted: true, reset: 30 }, team2: { exhausted: true, reset: 20 } }, { owner: true }), 'default');
  // auto off and active reserved: non-owner falls to a free allowed account, else null, never active
  const off = { ...cfg, auto: false, active: 'default' };
  assert.equal(pickAccount(off, {}, { owner: true }), 'default');
  assert.equal(pickAccount(off, {}, { owner: false }), 'team1');
  assert.equal(pickAccount(off, { team1: { exhausted: true }, team2: { exhausted: true } }, { owner: false }), null);
  // only reserved accounts exist
  const onlyDefault = normalize({ accounts: [{ id: 'default' }], reserveForOwner: ['default'] }, '/h');
  assert.equal(pickAccount(onlyDefault, {}, { owner: false }), null);
  assert.equal(pickAccount(onlyDefault, {}, { owner: true }), 'default');

  const home = await makeTmpAsync('res-pick-');
  try {
    const state = path.join(home, 'state');
    await fs.promises.mkdir(state, { recursive: true });
    await fs.promises.writeFile(path.join(state, 'claude-accounts.json'), JSON.stringify({ ...LIVE_SHAPE, reserveForOwner: ['default'] }));
    const m = createClaudeAccounts({ file: path.join(state, 'claude-accounts.json'), stateDir: state, home, now: () => NOW });
    await m.refresh();
    assert.equal(m.nextFor('team1', { owner: false }), 'team2');
    assert.equal(m.nextFor('team1', { owner: true }), 'default');
    const only = normalize({ accounts: [{ id: 'default' }, { id: 'team1' }], reserveForOwner: ['default'] }, home);
    await fs.promises.writeFile(path.join(state, 'claude-accounts.json'), JSON.stringify(only));
    const m2 = createClaudeAccounts({ file: path.join(state, 'claude-accounts.json'), stateDir: state, home, now: () => NOW });
    await m2.refresh();
    assert.equal(m2.nextFor('team1', { owner: false }), null);
  } finally { await fs.promises.rm(home, { recursive: true, force: true }); }
});

test('usableAccounts, accountsHealth and activeAccount: background/default callers skip reserved, owner opts in', async () => {
  const home = await makeTmpAsync('res-bg-');
  try {
    const state = path.join(home, 'state');
    await fs.promises.mkdir(state, { recursive: true });
    const accounts = [{ id: 'default', label: 'Claude Max' }];
    for (const id of ['team1', 'team2']) {
      const d = path.join(home, '.claude-accounts', id);
      await fs.promises.mkdir(d, { recursive: true });
      await fs.promises.writeFile(path.join(d, '.credentials.json'), '{}');
      accounts.push({ id, label: id, configDir: d });
    }
    const file = path.join(state, 'claude-accounts.json');
    await fs.promises.writeFile(file, JSON.stringify({ ...LIVE_SHAPE, accounts, reserveForOwner: ['default'] }));
    // background defaults (no owner option): default is excluded
    assert.deepEqual(usableAccounts(state, { home, now: () => NOW }).map((a) => a.id), ['team1', 'team2']);
    assert.deepEqual(usableAccounts(state, { home, now: () => NOW, owner: true }).map((a) => a.id), ['default', 'team1', 'team2']);
    const health = accountsHealth(state, { home, now: () => NOW });
    assert.equal(health.total, 3);
    assert.deepEqual(health.usable.map((a) => a.id), ['team1', 'team2']);
    assert.equal(health.allUsedUp, false);
    assert.equal(accountsHealth(state, { home, now: () => NOW, owner: true }).usable.length, 3);
    // a rate file that uses up every non-reserved account leaves nothing for background work
    const sec = (ms) => Math.round(ms / 1000);
    for (const id of ['team1', 'team2']) {
      await fs.promises.writeFile(rateFile(state, id), JSON.stringify({ at: NOW, rate_limits: { seven_day: { used_percentage: 100, resets_at: sec(NOW + 86400000) } } }));
    }
    assert.deepEqual(usableAccounts(state, { home, now: () => NOW }).map((a) => a.id), []);
    assert.equal(accountsHealth(state, { home, now: () => NOW }).allUsedUp, true);

    // activeAccount: non-owner (default) skips the reserved active; owner keeps it
    assert.equal(activeAccount(state, { home, now: () => NOW, owner: true }), null, 'owner on default: no config dir');
    const t1 = activeAccount(state, { home, now: () => NOW });
    assert.equal(t1?.id, 'team1');
    assert.equal(activeAccount(state, { home, now: () => NOW, id: 'default' })?.id, 'team1', 'explicit reserved id falls to allowed');
    assert.equal(activeAccount(state, { home, now: () => NOW, owner: true, id: 'team1' })?.id, 'team1');
    // everything reserved: non-owner fails safely (throws), owner still gets default
    await fs.promises.writeFile(file, JSON.stringify({ ...LIVE_SHAPE, accounts, reserveForOwner: ['default', 'team1', 'team2'] }));
    assert.throws(() => activeAccount(state, { home, now: () => NOW }), (e) => e.code === 'E_NO_ACCOUNT');
    assert.equal(activeAccount(state, { home, now: () => NOW, owner: true }), null);
    // absent key keeps legacy behaviour: default allowed
    for (const id of ['team1', 'team2']) await fs.promises.rm(rateFile(state, id), { force: true });
    await fs.promises.writeFile(file, JSON.stringify({ ...LIVE_SHAPE, accounts }));
    assert.equal(activeAccount(state, { home, now: () => NOW }), null);
    assert.deepEqual(usableAccounts(state, { home, now: () => NOW }).map((a) => a.id), ['default', 'team1', 'team2']);
  } finally { await fs.promises.rm(home, { recursive: true, force: true }); }
});

// ---- real server.js boot: createSession + settings over HTTP (temp state, temp HOME, private tmux socket) ----
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const TMP = hasTmux ? fs.realpathSync(makeTmp('reserve-srv-')) : null;
const SOCK = `reserve-srv-${randomBytes(4).toString('hex')}`;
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
  fs.writeFileSync(cfgFile, JSON.stringify({ ...LIVE_SHAPE, accounts, reserveForOwner: ['default'] }));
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

test('server POST /api/sessions: non-owner skips reserved active, explicit reserved is 403; owner keeps default; none left is 409', { skip: !hasTmux && 'no tmux' }, async () => {
  const s = await boot();
  // settings API validates and persists reserveForOwner
  let r = await s.api('POST', '/api/claude-accounts/settings', { reserveForOwner: 'default' }, true);
  assert.equal(r.status, 400);
  r = await s.api('POST', '/api/claude-accounts/settings', { reserveForOwner: ['ghost'] }, true);
  assert.equal(r.status, 404);
  r = await s.api('POST', '/api/claude-accounts/settings', { reserveForOwner: ['default'] }, true);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.reserveForOwner, ['default']);
  r = await s.api('GET', '/api/claude-accounts', null, true);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.reserveForOwner, ['default']);
  assert.deepEqual(r.body.accounts.map((a) => a.id), ['default', 'team1', 'team2']);
  const saved = JSON.parse(fs.readFileSync(s.cfgFile, 'utf8'));
  assert.deepEqual(saved.reserveForOwner, ['default']);
  assert.equal(saved.active, 'default');
  assert.deepEqual(saved.accounts.map((a) => a.id), ['default', 'team1', 'team2']);

  // non-owner (no dashboard headers): active default is reserved, so the launch moves to the first non-reserved usable account
  r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'res-ownercloak', agent: 'claude', cwd: s.home }, false);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.claudeAccount, 'team1');
  let line = await s.lineFor('res-ownercloak');
  assert.ok(line, `the fake claude never ran\n${s.log()}`);
  assert.match(line, /account=team1/);
  assert.ok(line.includes(`config=${s.accounts[1].configDir}`));

  // non-owner explicit reserved account -> 403, nothing starts
  r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'res-explicit', agent: 'claude', cwd: s.home, claudeAccount: 'default' }, false);
  assert.equal(r.status, 403);
  assert.match(r.body.error, /reserved for the owner/);
  await sleep(300);
  assert.equal(await s.lineFor('res-explicit'), null);

  // owner dashboard start on default (reserved) stays on default
  r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'res-owner', agent: 'claude', cwd: s.home, claudeAccount: 'default' }, true);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.claudeAccount, 'default');
  line = await s.lineFor('res-owner');
  assert.ok(line, `the fake claude never ran\n${s.log()}`);
  assert.match(line, /^account= config= /, 'default account has no GHOSTY_CLAUDE_ACCOUNT/CLAUDE_CONFIG_DIR');
  // owner implicit active also default
  r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'res-owner2', agent: 'claude', cwd: s.home }, true);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.claudeAccount, 'default');
  assert.match(await s.lineFor('res-owner2'), /^account= config= /);

  // no non-reserved account usable: non-owner implicit fails safely with 409 instead of falling back to default
  r = await s.api('POST', '/api/claude-accounts/settings', { reserveForOwner: ['default', 'team1', 'team2'] }, true);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'res-none', agent: 'claude', cwd: s.home }, false);
  assert.equal(r.status, 409);
  assert.match(r.body.error, /reserved for the owner and no other account is available/);
  await sleep(300);
  assert.equal(await s.lineFor('res-none'), null);
});
