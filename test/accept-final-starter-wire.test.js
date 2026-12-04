// The starter may record its session's accepted final result (owner 2026-12-04: with the manager paused, a session started by another session parked
// forever on "needs-manager: record the accepted final result"). Through the real server: stand-in agent panes on an isolated tmux socket, `lead`
// spawned `kid`; `peer` is another session. POST /api/manager/accept-final/kid by lead is ok, by peer is refused, and a pane that claims lead's name
// is recorded as itself and refused. No live session is touched.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';
import { NEXT_MESSAGE } from './helpers/stand-in.js';
import { serverEnv } from '../scripts/test-clock.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (t) => new Promise((r) => setTimeout(r, t));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const hasCurl = (() => { try { execFileSync('curl', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const CLOSE = { connection: 'close' };
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: POST /api/manager/accept-final/<s> by the session\'s starter is ok, by another session is refused', { timeout: 180_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('accept-starter-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', ownerStopTriage: 'off', routerShadow: false, wakeShadow: false }));
  writeFileSync(join(state, 'sessions.json'), JSON.stringify({ kid: { priority: 'P2', paused: false, seenAt: Date.now(), startedBy: 'lead' }, lead: { priority: 'P2', paused: false, seenAt: Date.now(), startedBy: 'owner' },
    peer: { priority: 'P2', paused: false, seenAt: Date.now(), startedBy: 'owner' } }));
  const socket = `acceptstarter${process.pid}`, tmuxBin = join(bin, 'tmux');
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  // a stand-in agent that only listens: what is typed into it goes to $1
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
${NEXT_MESSAGE}
printf '──────────────────────────────\\n❯ \\n──────────────────────────────\\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\\n'
while next_message; do [ -n "$line" ] && printf '%s\\n' "$line" >> "$1"; done
`);
  chmodSync(join(bin, 'claude'), 0o755);
  reapTmuxWhenGone(socket);
  const kidLog = join(base, 'kid.log');
  for (const [name, logf] of [['lead', join(base, 'lead.log')], ['kid', kidLog], ['peer', join(base, 'peer.log')]]) execFileSync(tmuxBin, ['new-session', '-d', '-s', name, '-x', '200', '-y', '50', `${join(bin, 'claude')} ${logf}`]);
  // a plain shell pane of the session `forger`: its curl is traced to this pane by the server (sender-verify.js)
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'forger', '-x', '200', '-y', '50', 'bash --norc --noprofile']);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), ...serverEnv() };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(url, () => log, { child });
  const call = async (method, path, body) => { const r = await fetch(url + path, { method, headers: { 'content-type': 'application/json', ...CLOSE }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, body: await r.json() }; };
  const row = async () => (await (await fetch(`${url}/api/sessions`, { headers: CLOSE })).json()).status.kid;
  const accepted = async () => (await call('GET', '/api/manager/accept-final')).body.accepted;
  for (let i = 0; i < 120 && (await row())?.starter !== 'lead'; i++) await sleep(500);
  assert.equal((await row())?.starter, 'lead', `kid answers to lead\n${log.slice(-2000)}`);

  // another session is refused; nothing is recorded
  const peer = await call('POST', '/api/manager/accept-final/kid', { by: 'peer', note: 'not mine' });
  assert.equal(peer.status, 403, JSON.stringify(peer.body));
  assert.equal(peer.body.ok, false); assert.match(peer.body.error, /session that started kid/);
  assert.equal((await accepted()).kid, undefined);

  // a pane that claims lead's name is recorded as itself (forger) and refused
  if (hasCurl) {
    const out = join(base, 'forged.json');
    execFileSync(tmuxBin, ['send-keys', '-t', 'forger', `curl -s -o ${out} -w '%{http_code}' -X POST -H 'content-type: application/json' -d '{"by":"lead"}' ${url}/api/manager/accept-final/kid > ${out}.code`, 'Enter']);
    for (let i = 0; i < 40 && !(existsSync(`${out}.code`) && readFileSync(`${out}.code`, 'utf8').length === 3); i++) await sleep(250);
    assert.equal(readFileSync(`${out}.code`, 'utf8'), '403', readFileSync(out, 'utf8'));
    assert.equal((await accepted()).kid, undefined);
  }

  // the starter records it: ok, recorded as lead's, and kid is told once
  const ok = await call('POST', '/api/manager/accept-final/kid', { by: 'lead', note: 'partial result accepted' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.ok, true); assert.equal(ok.body.accepted.by, 'lead');
  assert.equal((await accepted()).kid.by, 'lead');
  for (let i = 0; i < 40 && !(existsSync(kidLog) && /session that started it \(lead\)/.test(readFileSync(kidLog, 'utf8'))); i++) await sleep(250);
  assert.match(readFileSync(kidLog, 'utf8'), /accepted as final by the session that started it \(lead\)/);

  // reopen: refused for another session, ok for the starter
  assert.equal((await call('DELETE', '/api/manager/accept-final/kid?by=peer')).status, 403);
  assert.equal((await accepted()).kid.by, 'lead');
  const re = await call('DELETE', '/api/manager/accept-final/kid?by=lead');
  assert.equal(re.status, 200, JSON.stringify(re.body));
  assert.equal((await accepted()).kid, undefined);
  // lead may not record it for a session it did not start
  assert.equal((await call('POST', '/api/manager/accept-final/peer', { by: 'lead' })).status, 403);
});
