// auth.js + boards-bots-routes.js on the real server.js (Phase 0, criteria A1-A5), booted on a temp state dir, a temp HOME
// and a private tmux socket: no live state is touched.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { parseCookies, clientOf, strictOriginOk } from '../auth.js';
import { isGatedPath } from '../boards-bots-routes.js';
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('pure helpers: gated paths, cookies, client, strict origin', { skip: !hasTmux && 'no tmux' }, () => {
  for (const p of ['/api/auth/login', '/api/boards', '/api/boards/move', '/api/bots', '/api/bots/x/send', '/api/pages/refresh-ops']) assert.equal(isGatedPath(p), true, p);
  for (const p of ['/api/pages', '/api/botsx', '/api/sessions', '/api/authx', '/p/boards']) assert.equal(isGatedPath(p), false, p);
  assert.deepEqual(parseCookies('a=1; ghosty_auth=x.y%3D'), { a: '1', ghosty_auth: 'x.y=' });
  assert.equal(clientOf({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '192.0.2.9, 198.51.100.4' } }), '192.0.2.9');
  assert.equal(clientOf({ socket: { remoteAddress: '192.0.2.5' }, headers: { 'x-forwarded-for': '203.0.113.9' } }), '192.0.2.5');   // XFF only trusted from the local proxy
  assert.equal(strictOriginOk({ headers: { host: 'h:1' } }), false);
  assert.equal(strictOriginOk({ headers: { host: 'h:1', origin: 'null' } }), false);
  assert.equal(strictOriginOk({ headers: { host: 'h:1', origin: 'https://h:1' } }), true);
});

const TMP = fs.realpathSync(tmp('auth-srv-'));
const SOCK = `auth-${randomBytes(4).toString('hex')}`;
const REAL_TMUX = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';
const TMUX_WRAPPER = path.join(TMP, 'tmux-wrapper.sh');
fs.writeFileSync(TMUX_WRAPPER, `#!/bin/sh\nexec ${REAL_TMUX} -L ${SOCK} "$@"\n`, { mode: 0o755 });
let child = null;
after(() => {
  try { child?.kill('SIGKILL'); } catch { /* gone */ }
  try { execFileSync(REAL_TMUX, ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* no server */ }
});
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

test('server: login, gate, CSRF, rate limit, permissions, redaction; existing routes unchanged', { skip: !hasTmux && 'no tmux' }, async () => {
  const port = await freePort(), state = path.join(TMP, 'state'), home = path.join(TMP, 'home');
  fs.mkdirSync(state); fs.mkdirSync(home);
  child = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, PUBLIC_URL: 'https://box.example.ts.net',
      TMUX_BIN: TMUX_WRAPPER, TLS_KEY: path.join(TMP, 'none.pem'), TLS_CERT: path.join(TMP, 'none.pem') } });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`, origin = base;
  await waitServer(base, () => log, { child });
  const token = execFileSync(process.execPath, ['scripts/owner-token.js'], { cwd: ROOT, env: { ...process.env, GHOSTY_STATE_DIR: state }, encoding: 'utf8' }).trim();
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(fs.statSync(path.join(state, 'secrets', 'owner-token')).mode & 0o777, 0o600);
  const post = (p, body, h = {}) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(body) });

  // A1: no cookie -> 401; existing /api/pages untouched (still open)
  assert.equal((await fetch(`${base}/api/boards`)).status, 401);
  assert.equal((await fetch(`${base}/api/bots`)).status, 401);
  assert.equal((await fetch(`${base}/api/pages`)).status, 200);

  // A2 on login: no Origin / foreign Origin -> 403
  assert.equal((await post('/api/auth/login', { token })).status, 403);
  assert.equal((await post('/api/auth/login', { token }, { origin: 'https://evil.example.com' })).status, 403);

  // login
  const ok = await post('/api/auth/login', { token }, { origin });
  assert.equal(ok.status, 200);
  const setCookie = ok.headers.get('set-cookie');
  assert.match(setCookie, /^ghosty_auth=[^;]+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=2592000; Secure$/);
  const { csrf } = await ok.json();
  const cookie = setCookie.split(';')[0];
  const sessions = fs.readFileSync(path.join(state, 'auth-sessions.json'), 'utf8');
  assert.doesNotMatch(sessions, new RegExp(cookie.split('=')[1].split('.')[0]));   // only the hash is stored

  // A1 with cookie
  assert.deepEqual(await (await fetch(`${base}/api/boards`, { headers: { cookie } })).json(), { ok: true, boards: [] });
  assert.deepEqual(await (await fetch(`${base}/api/bots`, { headers: { cookie } })).json(), { ok: true, bots: [] });
  assert.equal((await (await fetch(`${base}/api/auth/me`, { headers: { cookie } })).json()).csrf, csrf);
  // a forged cookie (right shape, wrong signature) is refused
  assert.equal((await fetch(`${base}/api/boards`, { headers: { cookie: cookie.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')) } })).status, 401);

  // A2 on an authenticated write: no Origin, foreign Origin, no CSRF, wrong CSRF -> 403; all correct -> 200
  assert.equal((await post('/api/auth/logout', {}, { cookie, 'x-ghosty-csrf': csrf })).status, 403);
  assert.equal((await post('/api/auth/logout', {}, { cookie, 'x-ghosty-csrf': csrf, origin: 'https://evil.example.com' })).status, 403);
  assert.equal((await post('/api/auth/logout', {}, { cookie, origin })).status, 403);
  assert.equal((await post('/api/auth/logout', {}, { cookie, origin, 'x-ghosty-csrf': 'nope' })).status, 403);

  // A5: an error path carrying a token-shaped value and a stored secret comes back redacted
  const fake = 'ghp_' + 'Z'.repeat(36);
  fs.writeFileSync(path.join(state, 'boards.json'), JSON.stringify({ version: 1, boards: [{ id: 'a', label: 'a', owner: { type: 'user', login: 'u' }, number: 1, repo: fake, statusAliases: {} }] }));
  const bad = await fetch(`${base}/api/boards`, { headers: { cookie } });
  assert.equal(bad.status, 503);
  const badText = await bad.text();
  assert.doesNotMatch(badText, /ghp_Z/); assert.doesNotMatch(badText, new RegExp(token)); assert.match(badText, /\[redacted\]/);
  fs.unlinkSync(path.join(state, 'boards.json'));

  // logout works with everything right, and the cookie is dead afterwards
  assert.equal((await post('/api/auth/logout', {}, { cookie, origin, 'x-ghosty-csrf': csrf })).status, 200);
  assert.equal((await fetch(`${base}/api/boards`, { headers: { cookie } })).status, 401);

  // A3: 5 wrong tokens -> 401 each, the 6th attempt (even the right token) -> 429
  for (let i = 0; i < 5; i++) assert.equal((await post('/api/auth/login', { token: 'wrong' }, { origin })).status, 401);
  assert.equal((await post('/api/auth/login', { token }, { origin })).status, 429);
  // another tailnet client behind the local proxy has its own counter
  assert.equal((await post('/api/auth/login', { token }, { origin, 'x-forwarded-for': '192.0.2.7' })).status, 200);

  // A4: a 0755 secrets folder disables the routes with the reason
  fs.chmodSync(path.join(state, 'secrets'), 0o755);
  const off = await fetch(`${base}/api/boards`, { headers: { cookie } });
  assert.equal(off.status, 503); assert.match((await off.json()).error, /must be 0700/);
  fs.chmodSync(path.join(state, 'secrets'), 0o700);

  // existing route behaviour unchanged: a write with no Origin still reaches its own handler (not our 403)
  const send = await post('/api/send/zz-none', { keys: 'x' });
  assert.notEqual(send.status, 401);
});
