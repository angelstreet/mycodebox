// A fresh install has no manager.json (2026-12-29: a clean clone logged ENOENT at every pass, and the token budget, over-cap and session
// limit checks never ran). The real server on an empty state folder must take the defaults without an error.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
let child;
after(() => child?.kill('SIGKILL'));

test('server: an empty state folder starts on the defaults, with no missing manager.json error', { timeout: 90_000 }, async () => {
  const base = tmp('fresh-install-'), state = join(base, 'state'), home = join(base, 'home'), sock = join(base, 'tmux');
  [home, sock].forEach((d) => mkdirSync(d, { recursive: true }));
  const port = await freePort();
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: sock, HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state,
    GHOSTY_NO_UI_REVIEW_NIGHTLY: '1', TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem') };
  child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(`http://127.0.0.1:${port}`, () => log, { child });
  await new Promise((r) => setTimeout(r, 5000));   // several polls: the first one already logged the error
  assert.equal(existsSync(join(state, 'manager.json')), false, 'the case under test: no saved settings');
  assert.doesNotMatch(log, /ENOENT[^\n]*manager\.json/);
  assert.match(log, /\[manager\] on, auto-send ON/, 'docs/INSTALL.md "Two defaults" says so');
});
