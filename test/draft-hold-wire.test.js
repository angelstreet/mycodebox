// Who counts as the owner for the draft hold, through the real server: an isolated tmux socket, a stand-in agent whose box holds typed text,
// a temp state folder. No live session is touched. A script that posts without a name once typed onto a person's text (2026-11-30).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: an unnamed script send is held on a typed draft; the browser and by:"owner" type as before', { timeout: 120_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('hold-wire-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin'), got = join(base, 'got');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: false, aiTriage: 'off', routerShadow: false, wakeShadow: false }));
  const socket = `holdwire${process.pid}`, tmuxBin = join(bin, 'tmux');
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  // the box always shows a person's unsent text; every line that is submitted is logged
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
box() { clear; printf '──────────────────────────────\\n❯ half written note\\n──────────────────────────────\\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\\n'; }
box
while IFS= read -r line; do printf '%s\\n' "$line" >> '${got}'; box; done
`);
  chmodSync(join(bin, 'claude'), 0o755);
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'box', '-x', '200', '-y', '50', join(bin, 'claude')]);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem') };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(url, () => log);
  await sleep(1500);
  const post = (body, agent) => new Promise((done, fail) => {
    const r = request(`${url}/api/send/box`, { method: 'POST', headers: { 'content-type': 'application/json', origin: url, 'user-agent': agent } }, (res) => {
      let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => done({ status: res.statusCode, body: JSON.parse(t) }));
    });
    r.on('error', fail); r.end(JSON.stringify(body));
  });
  const submitted = async () => { await sleep(1500); return existsSync(got) ? readFileSync(got, 'utf8').split('\n').filter(Boolean) : []; };

  // what manager-watch.sh and manager-fresh.sh sent: an Origin header, curl, no name
  for (const keys of ['Watchdog nudge', '/exit']) assert.equal((await post({ keys }, 'curl/8.0')).body.held, 'draft', keys);
  assert.equal((await post({ key: 'Enter' }, 'curl/8.0')).status, 409);
  assert.equal((await post({ keys: 'from the manager', by: 'manager-agent' }, 'Mozilla/5.0')).body.held, 'draft', 'a named sender is held whatever it runs on');
  assert.deepEqual(await submitted(), []);
  assert.equal((await post({ keys: 'typed on the dashboard' }, 'Mozilla/5.0')).body.held, undefined);
  assert.equal((await post({ keys: 'typed by the owner tool', by: 'owner' }, 'curl/8.0')).body.held, undefined);
  const lines = await submitted();
  assert.equal(lines.length, 2, JSON.stringify(lines));
  assert.match(lines.join('|'), /typed on the dashboard.*typed by the owner tool/);
});
