// A message kept for a session is typed as soon as ghosty takes its late turn-end report, not at the next sweep or the 5 min timer.
// Real server, its own tmux socket and a stand-in agent pane stopped on a finished turn; the sweep is pushed out of the way.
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

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: a kept message is typed when the late turn end is taken, and not for a refused or a late stop report', { timeout: 90_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('done-check-heard-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: false, aiTriage: 'off', suggestionTriage: 'off', routerShadow: false, wakeShadow: false }));
  const at = Date.now();
  // a lease wake, not a lane result: a lane result for a session that ended on STATUS: done is dropped (owner 2026-12-03, done-no-wake.test.js)
  writeFileSync(join(state, 'pending-wakes.json'), JSON.stringify({ pending: [{ session: 'worker-session', key: 'granted:t1', text: 'the lane merged your branch', by: 'lease', at, due: at + 600_000, attempts: 0 }], done: [] }));
  const socket = `latewake${process.pid}`, tmuxBin = join(bin, 'tmux'), typed = join(base, 'typed.log');
  reapTmuxWhenGone(socket);   // a cut-off run never reaches after(): the server is ended once this process is gone
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
box() { printf '──────────────────────────────\\n❯ \\n──────────────────────────────\\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\\n'; }
printf '● The turn is over.\\n\\n  STATUS: done — turn finished\\n\\n✻ Crunched for 3s\\n\\n'
box
while read -r line; do [ -n "$line" ] && printf '%s\\n' "$line" >> ${typed}; done
`);
  chmodSync(join(bin, 'claude'), 0o755);
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'worker-session', '-x', '200', '-y', '50', join(bin, 'claude')]);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), TICK_MS: '500', STALL_SETTLE_MS: '1000', GHOSTY_PENDING_WAKE_SWEEP_MS: '600000', GHOSTY_PENDING_WAKE_SEC: '600' };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(url, () => log, { child });
  await sleep(8000);   // past the boot re-arm of kept wakes
  const token = readFileSync(join(state, 'reporter.token'), 'utf8').trim();
  const send = async (extra) => {
    const r = await fetch(`${url}/api/reporter/event`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ghosty-reporter-token': token },
      body: JSON.stringify({ v: 1, event: 'late', session: 'worker-session', sessionId: 'sid', ...extra }) });
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };
  const got = () => (existsSync(typed) ? readFileSync(typed, 'utf8') : '');
  const text = 'The turn is over.\n\nSTATUS: done — turn finished';

  assert.equal((await send({ of: 'turn.end', ago: -1, text, reason: 'answer' })).ignored, 'bad late report');
  await send({ of: 'stop', ago: 9000, text, backgroundWork: 0 });
  await sleep(6000);
  assert.equal(got(), '', `nothing is typed yet\n${log.slice(-2000)}`);

  assert.deepEqual(await send({ of: 'turn.end', ago: 9000, text, reason: 'answer' }), { ok: true });
  for (let i = 0; i < 30 && !got().includes('the lane merged'); i++) await sleep(500);
  assert.match(got(), /the lane merged your branch/, `typed within 15 s\n${log.slice(-3000)}\n${execFileSync(tmuxBin, ['capture-pane', '-p', '-t', 'worker-session'])}`);
});
