// An open viewer in the REAL server.js gets a screen change found by ANY poll, not only by the 1 s tick's. A request that needs a
// fresh status (GET /api/sessions, the pending-wake sweep, ...) runs the same poll: it stores the new text, so the tick sees no
// change afterwards, and the viewer kept the old screen until the next change (2026-11-30). TICK_MS is one hour here: after the
// boot tick only the request polls. Child server on a free loopback port, temp state dir and HOME, private tmux socket.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { waitServer } from './helpers/wait-server.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';
import { makeTmp } from '../scripts/tmp-mark.js';
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(makeTmp('viewersnap-'));
const SOCK = `viewersnap-${randomBytes(4).toString('hex')}`;
reapTmuxWhenGone(SOCK);   // a cut-off run never reaches after(): the server is ended once this process is gone
const REAL_TMUX = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';
const TMUX = path.join(TMP, 'tmux-wrapper.sh');
fs.writeFileSync(TMUX, `#!/bin/sh\nexec ${REAL_TMUX} -L ${SOCK} "$@"\n`, { mode: 0o755 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child = null, ws = null;

if (hasTmux) execFileSync(TMUX, ['new-session', '-d', '-s', 'view', '-x', '80', '-y', '20', 'cat']);

after(() => {
  try { ws?.terminate(); } catch { /* closed */ }
  try { child?.kill('SIGKILL'); } catch { /* gone */ }
  try { execFileSync(REAL_TMUX, ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* no server */ }
  fs.rmSync(path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, SOCK), { force: true });
  fs.rmSync(TMP, { recursive: true, force: true });
});

const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
async function until(what, ok, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ok()) return;
  assert.fail(`timed out: ${what}`);
}

test('a change found by a request\'s poll reaches the open viewer, once', { skip: !hasTmux && 'no tmux' }, async () => {
  const port = await freePort();
  const state = path.join(TMP, 'state'), home = path.join(TMP, 'home');
  fs.mkdirSync(state, { recursive: true }); fs.mkdirSync(home, { recursive: true });
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state,
    TMUX_BIN: TMUX, TICK_MS: '3600000', TLS_KEY: path.join(TMP, 'none.pem'), TLS_CERT: path.join(TMP, 'none.pem') };
  child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  await waitServer(base, () => log, { child });   // listening, and the boot tick's poll or this one has seen the pane
  await sleep(2000);

  const seen = [];
  ws = new WebSocket(`ws://127.0.0.1:${port}/ws/view`, { headers: { origin: base } });
  ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.type === 'snapshot') seen.push(m.pane); });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  await until('the first snapshot', () => seen.length > 0);
  // a poll with the viewer open, so the cached copy is the viewer's depth before the change
  await sleep(1700); await (await fetch(`${base}/api/sessions`)).json();
  await sleep(1000);

  const mark = `MARK-${randomBytes(4).toString('hex')}`;
  const withMark = () => seen.filter((p) => p.includes(mark)).length;
  execFileSync(TMUX, ['send-keys', '-t', '=view:', '-l', mark]);
  await sleep(1700);   // past the age at which /api/sessions polls again
  assert.equal(withMark(), 0, 'nothing has polled yet');
  const r = await (await fetch(`${base}/api/sessions`)).json();
  assert.ok(r.status.view, 'the request polled');
  await until('the viewer gets the screen the request\'s poll found', () => withMark() > 0, 5000);
  await sleep(1700); await (await fetch(`${base}/api/sessions`)).json(); await sleep(500);
  assert.equal(withMark(), 1, 'sent once; an unchanged screen is not sent again');
});
