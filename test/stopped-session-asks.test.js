// A stopped or archived session leaves NEEDS YOU (owner 2026-11-30): through the real server, with its own tmux socket.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { closeAsksOfStopped, readOpenAsks } from '../owner-asks.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const cleanups = [];
after(() => cleanups.reverse().forEach((f) => { try { f(); } catch { /* gone */ } }));

const ask = (id, session, extra = {}) => JSON.stringify({ at: '2026-11-30T06:00:00.000Z', id, session, state: 'open', question: `question ${id}?`, options: ['1 - yes', '2 - no'], floor: 'credentials', what: 'w', why: 'y', ...extra });

test('only the stopped session loses its asks: its own, and the manager’s about it', async () => {
  const file = join(tmp('stopasks-'), 'ledger.jsonl');
  writeFileSync(file, [ask('Q1', 'gone'), ask('Q2', 'manager:gone'), ask('Q3', 'manager', { source: 'gone' }), ask('Q4', 'gone-2'), ask('Q5', 'manager:other')].join('\n') + '\n');
  assert.deepEqual((await closeAsksOfStopped(file, 'gone', { how: 'archived' })).map((a) => a.id).sort(), ['Q1', 'Q2', 'Q3']);
  assert.deepEqual((await readOpenAsks(file)).map((a) => a.id).sort(), ['Q4', 'Q5']);
  assert.match(readFileSync(file, 'utf8'), /"via":"session-archived".*nothing approved/);
  assert.deepEqual(await closeAsksOfStopped(file, '', {}), []);
});

test('server: killing a session closes its open ask, leaves the others, and tells the manager', { timeout: 120_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('stopasks-wire-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', routerShadow: false, wakeShadow: false }));
  const ledger = join(state, 'manager-owner-asks.jsonl');
  writeFileSync(ledger, [ask('Q1', 'manager:stop-me'), ask('Q2', 'manager:keep-me')].join('\n') + '\n');
  const socket = `stopasks${process.pid}`, tmuxBin = join(bin, 'tmux');
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  for (const s of ['stop-me', 'keep-me']) execFileSync(tmuxBin, ['new-session', '-d', '-s', s, 'sleep 600']);
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  cleanups.push(() => execFileSync(tmuxBin, ['kill-server'], { stdio: 'ignore' }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem') };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(url, () => log);
  const open = async () => (await (await fetch(`${url}/api/owner-asks`)).json()).asks.map((a) => a.id).sort();
  assert.deepEqual(await open(), ['Q1', 'Q2']);
  const r = await fetch(`${url}/api/sessions/stop-me?confirm=stop-me&by=owner`, { method: 'DELETE', headers: { origin: url } });
  assert.equal(r.status, 200, await r.text());
  assert.deepEqual(await open(), ['Q2']);
  const events = existsSync(join(state, 'manager-events.jsonl')) ? readFileSync(join(state, 'manager-events.jsonl'), 'utf8') : '';
  assert.match(events, /stop-me:owner-ask-dropped:Q1/);
});

test('server: every way the owner or the app archives a session drops its asks; an account swap does not', () => {
  const src = readFileSync(join(ROOT, 'server.js'), 'utf8');
  assert.equal((src.match(/dropAsksOfStopped\([^)]*'archived'\)/g) || []).length, 3);   // park button, Mac row, archived in the Claude app
  const swap = src.slice(src.indexOf('async function swapClaudeAccount'), src.indexOf('async function swapClaudeAccount') + 1500);
  assert.doesNotMatch(swap, /dropAsksOfStopped/);
});
