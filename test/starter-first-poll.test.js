// The first status check after a restart already knows whether a starter is alive (suggestion 1 of the tester of T-261130-560255, 2026-11-30):
// with no earlier poll to read, every starter counted as gone, so a child lost its `starter` and was routed as the owner's.
// A starter counts only while an AI agent runs in its pane (suggestion 1 of the tester of T-261130-655f78): not a plain terminal, whatever its
// screen still shows, and no longer once its agent has exited.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, chmodSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: the first status check after a start names a live starter, and none for a starter that is gone or dead', { timeout: 120_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('starter-first-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', ownerStopTriage: 'off', routerShadow: false, wakeShadow: false }));
  const meta = (startedBy) => ({ priority: 'P2', paused: false, seenAt: Date.now(), ...(startedBy ? { startedBy } : {}) });
  writeFileSync(join(state, 'sessions.json'), JSON.stringify({ lead: meta(), kid: meta('lead'), shell: meta(), 'shell-kid': meta('shell'), quit: meta(), 'quit-kid': meta('quit'), opencode: meta(), 'oc-kid': meta('opencode'), orphan: meta('gone'), 'dead-lead': meta(), widow: meta('dead-lead') }));
  const socket = `starterfirst${process.pid}`, tmuxBin = join(bin, 'tmux');
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  reapTmuxWhenGone(socket);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  // a stand-in agent: a script named claude, which the process list shows as an agent; it stays until $GO exists
  const agent = join(bin, 'claude'), go = join(base, 'quit.go');
  writeFileSync(agent, '#!/bin/sh\nwhile [ -z "$1" ] || [ ! -e "$1" ]; do sleep 0.2; done\n'); chmodSync(agent, 0o755);
  for (const n of ['lead', 'kid', 'orphan', 'widow', 'shell-kid', 'quit-kid']) execFileSync(tmuxBin, ['new-session', '-d', '-s', n, n === 'lead' ? agent : 'sleep 600']);
  // an OpenCode starter
  writeFileSync(join(bin, 'opencode'), '#!/bin/sh\nwhile :; do sleep 0.2; done\n'); chmodSync(join(bin, 'opencode'), 0o755);
  for (const [n, cmd] of [['opencode', join(bin, 'opencode')], ['oc-kid', 'sleep 600']]) execFileSync(tmuxBin, ['new-session', '-d', '-s', n, cmd]);
  // a `ps` that fails while $PS_DOWN exists, and says that it did
  const psDown = join(base, 'ps.down'), psFailed = join(base, 'ps.failed');
  writeFileSync(join(bin, 'ps'), `#!/bin/sh\nif [ -e ${psDown} ]; then echo x >> ${psFailed}; exit 1; fi\nexec ${execFileSync('sh', ['-c', 'command -v ps']).toString().trim()} "$@"\n`); chmodSync(join(bin, 'ps'), 0o755);
  // a plain terminal that still shows an exited agent's screen
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'shell', "echo '⏺ bypass permissions on'; exec sleep 600"]);
  // an agent that exits later and leaves its terminal open
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'quit', `${agent} ${go}; exec sleep 600`]);
  // a starter whose pane has exited but is still listed
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'dead-lead', 'sleep 1', ';', 'set-option', '-t', 'dead-lead', 'remain-on-exit', 'on']);
  await sleep(2000);
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  // no tick before the first answer: it is the first poll
  const env = { PATH: `${bin}:${process.env.PATH}`, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), TICK_MS: '600000' };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  let first = null;
  for (const end = Date.now() + 60_000; !first; await sleep(50)) {
    try { const r = await fetch(`${url}/api/sessions`, { headers: { connection: 'close' } }); if (r.ok) first = (await r.json()).status; } catch { /* not up yet */ }
    if (Date.now() > end) throw new Error(`server did not start:\n${log}`);
  }
  assert.equal(first.kid.starter, 'lead', log.slice(-2000));
  assert.equal(first.orphan.starter, undefined);
  assert.equal(first['dead-lead'].state, 'offline');
  assert.equal(first.widow.starter, undefined);
  assert.equal(first['shell-kid'].starter, undefined, 'a plain terminal is no starter');
  assert.equal(first['quit-kid'].starter, 'quit');
  assert.equal(first['oc-kid'].starter, 'opencode');

  writeFileSync(go, '');
  // an action clears the cached status, so the next request polls again
  let later = first;
  for (const end = Date.now() + 30_000, prio = ['P1', 'P2']; later['quit-kid'].starter; await sleep(500)) {
    if (Date.now() > end) throw new Error(`quit-kid still answers to quit\n${JSON.stringify(later.quit)}\n${log.slice(-2000)}`);
    prio.reverse();
    await fetch(`${url}/api/session-meta/kid`, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close', origin: url }, body: JSON.stringify({ priority: prio[0] }) });
    later = (await (await fetch(`${url}/api/sessions`, { headers: { connection: 'close' } })).json()).status;
  }
  assert.equal(later.kid.starter, 'lead', 'a starter whose agent runs stays');
  assert.equal(later['shell-kid'].starter, undefined);

  // one failed process listing does not make every starter gone
  writeFileSync(psDown, '');
  for (let i = 0; i < 3; i++) {
    await sleep(500);
    await fetch(`${url}/api/session-meta/kid`, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close', origin: url }, body: JSON.stringify({ priority: i % 2 ? 'P1' : 'P2' }) });
    const down = (await (await fetch(`${url}/api/sessions`, { headers: { connection: 'close' } })).json()).status;
    assert.equal(down.kid.starter, 'lead', 'with ps failing the last list holds');
  }
  assert.ok(existsSync(psFailed), 'a status check ran while ps failed');
});
