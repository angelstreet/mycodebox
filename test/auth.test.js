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
import { strictOriginOk } from '../auth.js';
import { isGatedPath } from '../boards-bots-routes.js';
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('pure helpers: gated paths, strict origin', () => {
  for (const p of ['/api/boards', '/api/boards/move', '/api/bots', '/api/bots/x/send', '/api/pages/refresh-ops']) assert.equal(isGatedPath(p), true, p);
  for (const p of ['/api/pages', '/api/botsx', '/api/sessions', '/api/auth/login', '/api/authx', '/p/boards']) assert.equal(isGatedPath(p), false, p);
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

test('server: no login, strict origin on writes, permissions, redaction; existing routes unchanged', { skip: !hasTmux && 'no tmux' }, async () => {
  const port = await freePort(), state = path.join(TMP, 'state'), home = path.join(TMP, 'home');
  fs.mkdirSync(state); fs.mkdirSync(home);
  child = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, PUBLIC_URL: 'https://box.example.ts.net',
      TMUX_BIN: TMUX_WRAPPER, TLS_KEY: path.join(TMP, 'none.pem'), TLS_CERT: path.join(TMP, 'none.pem') } });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`, origin = base;
  await waitServer(base, () => log, { child });
  const post = (p, body, h = {}) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(body) });

  // No cookie, no token: the gated reads answer 200; no login route exists any more
  assert.deepEqual(await (await fetch(`${base}/api/boards`)).json(), { ok: true, boards: [] });
  { const j = await (await fetch(`${base}/api/bots`)).json(); assert.equal(j.ok, true); assert.deepEqual(j.bots, []); }
  assert.equal((await fetch(`${base}/api/pages`)).status, 200);
  assert.equal((await fetch(`${base}/api/auth/me`)).status, 404);
  assert.equal(fs.existsSync(path.join(state, 'secrets', 'owner-token')), false);   // no owner token is made

  // Writes keep the strict same-origin check: no Origin / foreign Origin -> 403, own Origin passes the gate (no CSRF header needed)
  assert.equal((await post('/api/bots/x/seen', {})).status, 403);
  assert.equal((await post('/api/bots/x/seen', {}, { origin: 'https://evil.example.com' })).status, 403);
  assert.equal((await post('/api/bots/x/seen', {}, { origin: 'null' })).status, 403);
  assert.notEqual((await post('/api/bots/x/seen', {}, { origin })).status, 403);

  // an error path carrying a token-shaped value and a stored secret comes back redacted
  const fake = 'ghp_' + 'Z'.repeat(36);
  fs.writeFileSync(path.join(state, 'boards.json'), JSON.stringify({ version: 1, boards: [{ id: 'a', label: 'a', owner: { type: 'user', login: 'u' }, number: 1, repo: fake, statusAliases: {} }] }));
  const bad = await fetch(`${base}/api/boards`);
  assert.equal(bad.status, 503);
  const badText = await bad.text();
  assert.doesNotMatch(badText, /ghp_Z/); assert.match(badText, /\[redacted\]/);
  fs.unlinkSync(path.join(state, 'boards.json'));

  // a 0755 secrets folder disables the routes with the reason
  fs.chmodSync(path.join(state, 'secrets'), 0o755);
  const off = await fetch(`${base}/api/boards`);
  assert.equal(off.status, 503); assert.match((await off.json()).error, /must be 0700/);
  fs.chmodSync(path.join(state, 'secrets'), 0o700);

  // existing route behaviour unchanged: a write with no Origin still reaches its own handler (not our 403)
  const send = await post('/api/send/zz-none', { keys: 'x' });
  assert.notEqual(send.status, 401);
});
