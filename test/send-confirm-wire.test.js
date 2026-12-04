// What a long send may call submitted, through the REAL server.js and tmux: an empty box after the Enter proves it only when the box was
// seen holding the message before it. Fake agent box, temp state, temp HOME, private tmux.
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
import { dashboardHeaders } from './helpers/dashboard.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(tmp('send-confirm-'));
const SOCK = `sendconfirm-${randomBytes(4).toString('hex')}`;
reapTmuxWhenGone(SOCK);   // a cut-off run never reaches after(): the server is ended once this process is gone
const REAL_TMUX = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';
const TMUX = path.join(TMP, 'tmux-wrapper.sh');
fs.writeFileSync(TMUX, `#!/bin/sh\nexec ${REAL_TMUX} -L ${SOCK} "$@"\n`, { mode: 0o755 });
// An input box like the agent's. 'shows': draws what is typed, Enter empties it. 'hides': never draws it (a screen that has not caught up).
const FAKE = path.join(TMP, 'fake-box.mjs');
fs.writeFileSync(FAKE, `let buf = '', pasting = false;
const draw = () => process.stdout.write('\\x1b[2J\\x1b[H' + '─'.repeat(40) + '\\n❯ ' + (process.argv[2] === 'shows' ? buf.replaceAll('\\n', '\\n  ') : '') + '\\n' + '─'.repeat(40) + '\\n');
process.stdin.setRawMode(true);
process.stdin.on('data', (d) => {
  for (const part of String(d).split(/(\\x1b\\[20[01]~|[\\s\\S])/).filter(Boolean)) {
    if (part === '\\x1b[200~') pasting = true; else if (part === '\\x1b[201~') pasting = false;
    else if (part === '\\r') buf = pasting ? buf + '\\n' : ''; else buf += part;
  }
  draw();
});
process.stdout.write('\\x1b[?2004h'); draw();
`);
if (hasTmux) for (const mode of ['shows', 'hides']) execFileSync(TMUX, ['new-session', '-d', '-s', mode, '-x', '300', '-y', '20', `${process.execPath} ${FAKE} ${mode}`]);
let child = null;

after(() => {
  try { child?.kill('SIGKILL'); } catch { /* gone */ }
  try { execFileSync(REAL_TMUX, ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* no server */ }
  fs.rmSync(path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, SOCK), { force: true });
});

const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

test('server: a long send is submitted:true only when the box was seen holding it before the Enter', { skip: !hasTmux && 'no tmux' }, async () => {
  const port = await freePort();
  const state = path.join(TMP, 'state'), home = path.join(TMP, 'home');
  fs.mkdirSync(state); fs.mkdirSync(home);
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state,
    TMUX_BIN: TMUX, TLS_KEY: path.join(TMP, 'none.pem'), TLS_CERT: path.join(TMP, 'none.pem') };
  child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  await waitServer(base, () => log, { child });
  const send = async (s) => (await fetch(`${base}/api/send/${s}`, { method: 'POST', headers: { ...dashboardHeaders(base), 'content-type': 'application/json' }, body: JSON.stringify({ keys: 'sample message line one\nsample line two' }) })).json();
  const journal = () => JSON.parse(fs.readFileSync(path.join(state, 'send-journal.json'), 'utf8')).records.map((r) => r.session);

  const seen = await send('shows');
  assert.equal(seen.submitted, true, JSON.stringify(seen));
  assert.deepEqual(journal(), [], 'a confirmed send leaves the journal at once');

  const unseen = await send('hides');
  assert.equal(unseen.submitted, undefined, `an empty box alone proves nothing: ${JSON.stringify(unseen)}`);
  assert.deepEqual(journal(), ['hides'], 'kept for the later check');
});
