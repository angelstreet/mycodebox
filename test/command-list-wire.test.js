// A finished turn keeps its stop while Claude's command list is open, through the real server: an isolated tmux socket, a stand-in agent that
// draws one screen after another, a temp state folder. No live session is touched. With a tall list the session read idle, the stop was
// dropped and the saved draft flag with it (T-261130-cddd24, seen live; a test that hands the manager the state cannot see this).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, chmodSync, rmSync, renameSync } from 'node:fs';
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

const RULE = '─'.repeat(60);
const box = (typed) => [RULE, `❯ ${typed}`, RULE];
const footer = '  ⏵⏵ bypass permissions on';
const list = (rows) => [...Array.from({ length: rows }, (_, i) => `  /cmd-${i}      what it does`), '    ↓ 75 more'];
const turn = (status) => ['❯ do the probe', '', '⏺ The probe ran.', '', `  ${status}`, '', '✻ Baked for 20s', ''];

test('server: a finished turn stays done, with its draft flag, while a tall command list is open under the box', { timeout: 180_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('cmdlist-wire-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin'), screens = join(base, 'screens');
  [state, home, bin, screens].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: false, aiTriage: 'off', routerShadow: false, wakeShadow: false }));
  const socket = `cmdlist${process.pid}`, tmuxBin = join(bin, 'tmux');
  reapTmuxWhenGone(socket);   // a cut-off run never reaches after(): the server is ended once this process is gone
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  // draws $1, and again each time that file is replaced
  writeFileSync(join(bin, 'claude'), '#!/bin/bash\nlast=\nwhile :; do now=$(cat "$1"); [ "$now" = "$last" ] || { printf \'\\033[2J\\033[3J\\033[H%s\' "$now"; last=$now; }; sleep 0.3; done\n');
  chmodSync(join(bin, 'claude'), 0o755);
  const cases = { done: 'STATUS: done — probe ran', owner: 'STATUS: needs-owner: which colour?', plain: 'Shall I continue?' };
  const draw = (name, rows) => { writeFileSync(join(screens, `${name}.new`), rows.join('\n')); renameSync(join(screens, `${name}.new`), join(screens, name)); };
  for (const name of Object.keys(cases)) {
    draw(name, ['❯ do the probe', '', '✻ Working… (esc to interrupt)', '', ...box(''), footer]);
    execFileSync(tmuxBin, ['new-session', '-d', '-s', name, '-x', '100', '-y', '45', join(bin, 'claude'), join(screens, name)]);
  }
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin,
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem') };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(url, () => log, { child });
  const seen = async () => (await (await fetch(`${url}/api/sessions`)).json()).status;
  const until = async (what, ok) => {
    let last;
    for (let i = 0; i < 100; i++) { last = await seen(); if (Object.keys(cases).every((n) => ok(last[n]))) return last; await sleep(500); }
    assert.fail(`${what}: ${JSON.stringify(Object.fromEntries(Object.keys(cases).map((n) => [n, { state: last[n]?.state, draft: last[n]?.stall?.draft ?? null }])))}`);
  };

  await until('working', (s) => s?.state === 'working');
  for (const [name, status] of Object.entries(cases)) draw(name, [...turn(status), ...box(''), footer]);
  const before = await until('finished, empty box', (s) => s?.state === 'done' && s.stall?.draft === false);
  for (const [name, status] of Object.entries(cases)) draw(name, [...turn(status), ...box('/co'), ...list(22)]);
  const open = await until('tall list open', (s) => s?.state === 'done' && s.stall?.draft === true);
  for (const name of Object.keys(cases)) {
    assert.equal(open[name].stall.case, before[name].stall.case, `${name}: the same stop`);
    assert.equal(open[name].stall.excerpt, before[name].stall.excerpt, `${name}: the closing text is the turn's, not the command list`);
  }
  await sleep(4000);   // it stays so: the report from live was idle from the first tick on
  for (const s of Object.values(await seen())) assert.deepEqual([s.state, s.stall?.draft], ['done', true]);
});
