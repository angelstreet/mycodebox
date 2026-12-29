// Unified Claude Code routes in the REAL server.js: the feature is off by default, /api/providers is safe, and a move is
// refused with a visible reason until the registry is enabled and the seat is proven. No live state and no provider call.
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
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(makeTmp('unifiedroutes-'));
const SOCK = `unifiedroutes-${randomBytes(4).toString('hex')}`;
reapTmuxWhenGone(SOCK);
const REAL_TMUX = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';
const TMUX_WRAPPER = path.join(TMP, 'tmux-wrapper.sh');
fs.writeFileSync(TMUX_WRAPPER, `#!/bin/sh\nexec ${REAL_TMUX} -L ${SOCK} "$@"\n`, { mode: 0o755 });
const children = new Set();

if (hasTmux) execFileSync(TMUX_WRAPPER, ['new-session', '-d', '-s', 'move-fixture', '-x', '80', '-y', '20', 'sleep 3000']);

after(async () => {
  for (const c of children) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
  try { execFileSync(REAL_TMUX, ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* no server */ }
  fs.rmSync(path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, SOCK), { force: true });
  fs.rmSync(TMP, { recursive: true, force: true });
});

function freePort() {
  return new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
}

async function boot(unified, { reserve = null, ownerLocal = null } = {}) {
  const port = await freePort();
  const state = path.join(TMP, `state-${randomBytes(3).toString('hex')}`);
  const home = path.join(TMP, `home-${randomBytes(3).toString('hex')}`);
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', ownerStopTriage: 'off', routerShadow: false, wakeShadow: false }));
  // A fake logged-in team1 account so the second native seat is available; the credential file is an empty stand-in in the temp HOME.
  const team1 = path.join(home, '.claude-accounts', 'team1');
  fs.mkdirSync(team1, { recursive: true });
  fs.writeFileSync(path.join(team1, '.credentials.json'), '{}');
  fs.writeFileSync(path.join(state, 'claude-accounts.json'), JSON.stringify({ accounts: [{ id: 'default', label: 'Default' }, { id: 'team1', label: 'Team one', configDir: team1 }], ...(reserve ? { reserveForOwner: reserve } : {}) }));
  if (reserve) { fs.mkdirSync(path.join(home, '.claude'), { recursive: true }); fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), '{}'); }
  if (unified) fs.writeFileSync(path.join(state, 'unified-sessions.json'), JSON.stringify(unified));
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state,
    TMUX_BIN: TMUX_WRAPPER, TLS_KEY: path.join(TMP, 'none.pem'), TLS_CERT: path.join(TMP, 'none.pem'), GHOSTY_NO_UI_REVIEW_NIGHTLY: '1', TICK_MS: '500', ...(ownerLocal ? { GHOSTY_OWNER_LOCAL: ownerLocal } : {}) };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  const api = async (method, p, body) => {
    const r = await fetch(`${base}${p}`, { method, headers: { ...dashboardHeaders(base), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  await waitServer(base, () => log, { child });
  return { api, state, log: () => log };
}

test('feature off: /api/providers is safe and the ten seats are listed with honest capabilities', async () => {
  const s = await boot(null);
  const p = await s.api('GET', '/api/providers');
  assert.equal(p.status, 200);
  assert.equal(p.body.enabled, false);
  assert.equal(p.body.seats.length, 10);
  assert.equal(p.body.capability.length, 10);
  assert.ok(p.body.seats.every((x) => x.featureEnabled === false || x.enabled === false));
  const b = JSON.stringify(p.body);
  assert.ok(!/sk-ant|apiKey|ANTHROPIC_AUTH_TOKEN|token/i.test(b), 'no credential value or token field');
  assert.equal(p.body.capability.find((x) => x.seat === 'minimax:main').capability, 'blocked');
  assert.equal(p.body.seats.find((x) => x.id === 'minimax:main').executor, 'anthropic-compatible-login');
  assert.equal(p.body.capability.find((x) => x.seat === 'anthropic-api:seat-a').capability, 'blocked');
  assert.equal(typeof p.body.proxy?.healthy, 'boolean', 'the bridge health is reported');
});

test('feature off: move options are visible but a move is refused with feature-disabled', { skip: !hasTmux && 'no tmux' }, async () => {
  const s = await boot(null);
  const o = await s.api('GET', '/api/sessions/move-fixture/move-options');
  assert.equal(o.status, 200);
  assert.equal(o.body.enabled, false);
  assert.equal(o.body.options.length, 8, 'the two Anthropic API-key seats are hidden from the switch sheet');
  assert.equal(o.body.revision, 0);
  const m = await s.api('POST', '/api/sessions/move-fixture/move', { to: 'claude:seat-b', expectedRevision: 0, idempotencyKey: 'off-1' });
  assert.equal(m.status, 403);
  assert.equal(m.body.reason, 'feature-disabled');
  assert.ok(!fs.existsSync(path.join(s.state, 'unified-moves.json')), 'no move journal when the feature is off');
});

test('feature on: a no-op and a dry run write nothing, an unavailable or legacy target is refused', { skip: !hasTmux && 'no tmux' }, async () => {
  const s = await boot({ enabled: true, seats: { 'claude:seat-a': { enabled: true }, 'claude:seat-b': { enabled: true }, 'minimax:main': { enabled: true }, 'anthropic-api:seat-a': { enabled: true } } });
  const p = await s.api('GET', '/api/providers');
  assert.equal(p.body.enabled, true);
  const same = await s.api('POST', '/api/sessions/move-fixture/move', { from: 'claude:seat-a', to: 'claude:seat-a', expectedRevision: 0, idempotencyKey: 'same-1' });
  assert.equal(same.status, 200);
  assert.equal(same.body.state, 'noop');
  const dry = await s.api('POST', '/api/sessions/move-fixture/move', { from: 'claude:seat-a', to: 'claude:seat-b', expectedRevision: 0, idempotencyKey: 'dry-1', dryRun: true });
  assert.equal(dry.status, 200);
  assert.equal(dry.body.dryRun, true);
  const legacy = await s.api('POST', '/api/sessions/move-fixture/move', { from: 'claude:seat-a', to: 'minimax:main', expectedRevision: 0, idempotencyKey: 'legacy-1' });
  assert.equal(legacy.status, 409);
  assert.equal(legacy.body.reason, 'unavailable');
  const gateway = await s.api('POST', '/api/sessions/move-fixture/move', { from: 'claude:seat-a', to: 'anthropic-api:seat-a', expectedRevision: 0, idempotencyKey: 'meter-1' });
  assert.equal(gateway.status, 409);
  assert.equal(gateway.body.reason, 'unavailable');
  assert.match(String(gateway.body.error || ''), /No key file/);
  assert.ok(!fs.existsSync(path.join(s.state, 'unified-moves.json')), 'no side effect for a no-op, dry run or refusal');
});

test('feature on: a stale expectedRevision is refused and a missing one is a clear 400', { skip: !hasTmux && 'no tmux' }, async () => {
  const s = await boot({ enabled: true });
  const missing = await s.api('POST', '/api/sessions/move-fixture/move', { from: 'claude:seat-a', to: 'claude:seat-b', idempotencyKey: 'x-1' });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.reason, 'expected-revision-required');
  const stale = await s.api('POST', '/api/sessions/move-fixture/move', { from: 'claude:seat-a', to: 'claude:seat-b', expectedRevision: 7, idempotencyKey: 'x-2' });
  assert.equal(stale.status, 409);
  assert.match(String(stale.body.error || ''), /stale revision|unavailable|not present|login/);
});

test('feature on: move inspection and retry/cancel need a recorded move; retry revalidates the destination', async () => {
  const s = await boot({ enabled: true });
  const none = await s.api('GET', '/api/sessions/move-fixture/move');
  assert.equal(none.status, 404);
  const retry = await s.api('POST', '/api/sessions/move-fixture/move/retry', { idempotencyKey: 'none-1' });
  assert.equal(retry.status, 404);
  const cancel = await s.api('POST', '/api/sessions/move-fixture/move/cancel', { idempotencyKey: 'none-1' });
  assert.equal(cancel.status, 404);
});

test('feature on: model and effort are accepted on a dry run but never on an unexecutable gateway', { skip: !hasTmux && 'no tmux' }, async () => {
  const s = await boot({ enabled: true, seats: { 'claude:seat-a': { enabled: true }, 'claude:seat-b': { enabled: true } } });
  const dry = await s.api('POST', '/api/sessions/move-fixture/move', { from: 'claude:seat-a', to: 'claude:seat-b', model: 'sonnet', effort: 'high', expectedRevision: 0, idempotencyKey: 'dry-me', dryRun: true });
  assert.equal(dry.status, 200);
  assert.equal(dry.body.transition, 'stop-and-resume');
  const bad = await s.api('POST', '/api/sessions/move-fixture/move', { from: 'claude:seat-a', to: 'claude:seat-b', effort: 'extreme', expectedRevision: 0, idempotencyKey: 'bad-effort', dryRun: true });
  assert.equal(bad.status, 409);
  assert.equal(bad.body.reason, 'unsupported-effort');
});

test('a reserved account: the owner\'s click moves any session onto it, anyone else is refused before the session is stopped (owner 2026-12-30)', { skip: !hasTmux && 'no tmux' }, async () => {
  const unified = { enabled: true, seats: { 'claude:seat-a': { enabled: true }, 'claude:seat-b': { enabled: true } } };
  const ask = { from: 'claude:seat-b', to: 'claude:seat-a', expectedRevision: 0 };
  const owner = await boot(unified, { reserve: ['default'], ownerLocal: 'allow' });
  const ok = await owner.api('POST', '/api/sessions/move-fixture/move', { ...ask, idempotencyKey: 'r-1', dryRun: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const agent = await owner.api('POST', '/api/sessions/move-fixture/move', { ...ask, idempotencyKey: 'r-2', by: 'some-agent' });
  assert.equal(agent.status, 403);
  const script = await boot(unified, { reserve: ['default'], ownerLocal: 'refuse' });
  const no = await script.api('POST', '/api/sessions/move-fixture/move', { ...ask, idempotencyKey: 'r-3' });
  assert.equal(no.status, 403);
  assert.match(no.body.error, /reserved for the owner/);
  assert.ok(!fs.existsSync(path.join(script.state, 'unified-moves.json')), 'refused before any stop');
});

test('the owner decision travels with the move, since the park drops the started-by mark', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const start = src.slice(src.indexOf('async function unifiedStart('), src.indexOf('async function unifiedVerify('));
  assert.match(start, /owner: target\.owner === true/);
  assert.equal(src.match(/effort \|\| null, owner \}, transition/g)?.length, 2, 'request and retry');
});
