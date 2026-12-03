// Every `late` report that reaches the real server leaves one row in stalls.jsonl: applied, or ignored and why. No reply text.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: each late report is logged as applied or ignored with the reason, and nothing else is', { timeout: 90_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('late-log-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: false, aiTriage: 'off', suggestionTriage: 'off', routerShadow: false, wakeShadow: false }));
  const socket = `latelog${process.pid}`, tmuxBin = join(bin, 'tmux');   // its own tmux server: no live session is listed or touched
  reapTmuxWhenGone(socket);   // a cut-off run never reaches after(): the server is ended once this process is gone
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'worker-session', 'sleep 600']);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem') };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(url, () => log, { child });
  const token = readFileSync(join(state, 'reporter.token'), 'utf8').trim();
  const send = async (event, extra) => {
    const r = await fetch(`${url}/api/reporter/event`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ghosty-reporter-token': token },
      body: JSON.stringify({ v: 1, event, session: 'worker-session', sessionId: 'sid', ...extra }) });
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };
  const rows = () => { try { return readFileSync(join(state, 'stalls.jsonl'), 'utf8').split('\n').filter((l) => l.includes('"late-report"')).map((l) => JSON.parse(l)); } catch { return []; } };

  assert.deepEqual(await send('late', { of: 'turn.end', ago: 5000, text: 'private reply words', reason: 'answer' }), { ok: true });
  await send('prompt', { text: 'next task' });
  await send('late', { of: 'stop', ago: 9000, text: 'private reply words' });
  await send('turn.end', { text: 'on time', reason: 'answer' });   // not late: no row
  for (let i = 0; i < 50 && rows().length < 2; i++) await new Promise((r) => setTimeout(r, 100));
  const got = rows();
  for (const r of got) assert.ok(Date.parse(r.at));
  assert.deepEqual(got.map(({ at: _at, ...r }) => r), [
    { type: 'late-report', session: 'worker-session', of: 'turn.end', ago: 5000, applied: true, why: null },
    { type: 'late-report', session: 'worker-session', of: 'stop', ago: 9000, applied: false, why: 'newer activity' },
  ]);
});
