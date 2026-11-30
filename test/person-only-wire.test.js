// Through the real server: no agent answers a session's permission prompt or person-only confirm through /api/send or /api/send-many; the owner's
// dashboard still does (person-only.js, suggestion 1 of T-261130-560255). One stand-in agent pane on an isolated tmux socket shows a CLI permission menu.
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
const CLOSE = { connection: 'close' };
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: a permission prompt is answered by the owner\'s dashboard only; an agent\'s note on a plain stop still goes through', { timeout: 120_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('person-only-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', ownerStopTriage: 'off', routerShadow: false, wakeShadow: false }));
  writeFileSync(join(state, 'sessions.json'), JSON.stringify({ kid: { priority: 'P2', paused: false, seenAt: Date.now(), startedBy: 'lead' }, lead: { priority: 'P2', paused: false, seenAt: Date.now() } }));
  const socket = `personok${process.pid}`, tmuxBin = join(bin, 'tmux');
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  const kidLog = join(base, 'kid.log'), flag = join(base, 'menu');
  // the stand-in agent: while the flag file exists it shows a permission menu, else a plain input box; it logs what is typed into it
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
draw() { clear; if [ -e "${flag}" ]; then printf '● I will run the deploy.\\n\\n Bash command\\n   ./deploy.sh --prod\\n\\n Do you want to proceed?\\n ❯ 1. Yes\\n   2. Yes, and don'"'"'t ask again for ./deploy.sh commands\\n   3. No, and tell Claude what to do differently (esc)\\n'; else printf '● Ready.\\n\\n──────────────\\n❯ \\n──────────────\\n  ⏵⏵ bypass permissions on\\n'; fi; }
draw
while IFS= read -r line; do printf '%s\\n' "$line" >> "$1"; draw; done
`);
  chmodSync(join(bin, 'claude'), 0o755);
  reapTmuxWhenGone(socket);
  writeFileSync(flag, '');
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'lead', '-x', '200', '-y', '50', `${join(bin, 'claude')} ${join(base, 'lead.log')}`]);
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'kid', '-x', '200', '-y', '50', `${join(bin, 'claude')} ${kidLog}`]);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), TICK_MS: '500', STALL_SETTLE_MS: '1000' };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(`${url}`, () => log);
  await sleep(2000);
  const post = async (path, body, headers = {}) => { const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...CLOSE, ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const typed = () => (existsSync(kidLog) ? readFileSync(kidLog, 'utf8') : '');
  const dashboard = { origin: url, 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) test' };

  // the menu is up: its starter, the manager and a peer are refused, by key or by text, on both routes; nothing reaches the pane
  for (const body of [{ key: '1', by: 'lead' }, { keys: 'yes', by: 'lead' }, { keys: '2', by: 'manager-agent' }, { key: 'Enter', by: 'some-peer' }]) {
    const r = await post('/api/send/kid', body);
    assert.equal(r.status, 409, JSON.stringify(body)); assert.match(r.body.error, /^kid is at a permission prompt: only the owner answers it/);
  }
  const many = await post('/api/send-many', { sessions: ['kid', 'lead'], keys: 'yes', by: 'manager-agent' });
  assert.ok(many.body.results, JSON.stringify(many));
  assert.deepEqual(many.body.results.map((x) => [x.session, x.ok === false]), [['kid', true], ['lead', true]]);
  await sleep(1000);
  assert.equal(typed(), '', 'nothing was typed into the menu');
  // the owner's dashboard answers it
  assert.equal((await post('/api/send/kid', { keys: 'owner says yes' }, dashboard)).status, 200);
  for (let i = 0; i < 20 && !typed().includes('owner says yes'); i++) await sleep(250);
  assert.match(typed(), /owner says yes/);
  // the menu is gone: the starter's note goes through
  rmSync(flag); await post('/api/send/kid', { keys: 'redraw' }, dashboard); await sleep(800);
  assert.equal((await post('/api/send/kid', { keys: 'carry on with the tests', by: 'lead' })).status, 200);
  for (let i = 0; i < 20 && !typed().includes('carry on'); i++) await sleep(250);
  assert.match(typed(), /carry on with the tests/);
  const refused = readFileSync(join(state, 'stalls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === 'send-refused' && e.reason === 'a permission prompt');
  assert.ok(refused.length >= 5, `refusals logged (${refused.length})`);
});
