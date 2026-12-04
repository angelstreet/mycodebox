// A full disk (owner 2026-11-28: an image send only said "failed · retry"): the REAL server.js says "disk full" for an upload and a send,
// and a message already typed is not reported as failed because its record could not be saved. Temp state, temp HOME, private tmux.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { waitServer } from './helpers/wait-server.js';
import { isDiskFull, failureOf } from '../disk-error.js';
import { dashboardHeaders } from './helpers/dashboard.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';
import { makeTmp } from '../scripts/tmp-mark.js';
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(makeTmp('diskfull-'));
const SOCK = `diskfull-${randomBytes(4).toString('hex')}`;
reapTmuxWhenGone(SOCK);   // a cut-off run never reaches after(): the server is ended once this process is gone
const REAL_TMUX = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';
const TMUX = path.join(TMP, 'tmux-wrapper.sh');
const TMUX_FULL = path.join(TMP, 'tmux-full');
const FLAG = path.join(TMP, 'disk-full');
fs.writeFileSync(TMUX, `#!/bin/sh\nif [ "$1" = set-buffer ] && [ -e ${TMUX_FULL} ]; then echo 'write failed: No space left on device' >&2; exit 1; fi\nexec ${REAL_TMUX} -L ${SOCK} "$@"\n`, { mode: 0o755 });
if (hasTmux) execFileSync(TMUX, ['new-session', '-d', '-s', 'box', '-x', '80', '-y', '20', 'cat']);
let child = null;

after(() => {
  try { child?.kill('SIGKILL'); } catch { /* gone */ }
  try { execFileSync(REAL_TMUX, ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* no server */ }
  fs.rmSync(path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, SOCK), { force: true });
  fs.rmSync(TMP, { recursive: true, force: true });
});

const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

test('isDiskFull / failureOf: by code or by a child process message; other errors keep their status and words', { skip: !hasTmux && 'no tmux' }, async () => {
  assert.ok(isDiskFull({ code: 'ENOSPC' }));
  assert.ok(isDiskFull({ stderr: 'fatal: No space left on device' }));
  assert.ok(!isDiskFull(new Error('no such session')));
  const f = await failureOf({ code: 'ENOSPC' }, '/x', async () => ({ bavail: 0, bsize: 4096 }));
  assert.deepEqual(f, { status: 507, body: { ok: false, reason: 'disk_full', error: 'codebox disk full (0.0 GB free): free some space, then send again' } });
  assert.deepEqual(await failureOf(Object.assign(new Error('no such session'), { status: 404 }), '/x'), { status: 404, body: { ok: false, error: 'no such session' } });
});

test('server: upload and send answer 507 disk_full; a typed message with an unsaved record is still "sent"', { skip: !hasTmux && 'no tmux' }, async () => {
  const port = await freePort();
  const state = path.join(TMP, 'state'), home = path.join(TMP, 'home');
  fs.mkdirSync(state, { recursive: true }); fs.mkdirSync(home, { recursive: true });
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, FULL_DISK_FLAG: FLAG,
    TMUX_BIN: TMUX, TLS_KEY: path.join(TMP, 'none.pem'), TLS_CERT: path.join(TMP, 'none.pem') };
  child = spawn(process.execPath, ['--import', path.join(ROOT, 'test', 'fixtures', 'fake-full-disk.mjs'), 'server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  await waitServer(base, () => log, { child });
  const post = async (p, body, type = 'application/json') => {
    const r = await fetch(`${base}${p}`, { method: 'POST', headers: { ...dashboardHeaders(base), 'content-type': type }, body: type === 'application/json' ? JSON.stringify(body) : body });
    return { status: r.status, body: await r.json() };
  };

  fs.writeFileSync(FLAG, '');
  const up = await post('/api/upload', Buffer.from([1, 2, 3]), 'image/png');
  assert.equal(up.status, 507, JSON.stringify(up.body));
  assert.equal(up.body.reason, 'disk_full');
  assert.match(up.body.error, /disk full \(\d+\.\d GB free\)/);

  const sent = await post('/api/send/box', { keys: 'typed-while-full' });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.match(execFileSync(TMUX, ['capture-pane', '-p', '-t', '=box:']).toString(), /typed-while-full/);

  fs.rmSync(FLAG);
  fs.writeFileSync(TMUX_FULL, '');
  const refused = await post('/api/send/box', { keys: 'not typed' });
  assert.equal(refused.status, 507, JSON.stringify(refused.body));
  assert.equal(refused.body.reason, 'disk_full');
  const many = await post('/api/send-many', { sessions: ['box'], keys: 'not typed' });
  assert.equal(many.body.results[0].reason, 'disk_full', JSON.stringify(many.body));
});
