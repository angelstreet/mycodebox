// A stopped or archived session leaves NEEDS YOU and the Suggestions list (owner 2026-11-30): through the real server, with its own tmux socket.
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
import { createSuggestions } from '../suggestions.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';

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

const TEXTS = ['', 'Rename the camera overlay legend', 'Cache the weather forecast tiles', 'Shorten the invoice export filename', 'Add a spinner while uploading video', 'Sort the playlist by duration'];   // unlike each other: the ledger merges near twins
const item = (n, extra = {}) => ({ n, tier: 'worth', text: TEXTS[n], at: 1, ...extra });
const parked = (n) => item(n, { answer: 'owner', proposed: 'yes', why: 'w', fable: 'doubt', who: 'owner' });
const seed = (dir, s) => writeFileSync(join(dir, 'suggestions.json'), JSON.stringify({ since: '2026-11-01T00:00:00.000Z', s }));

test('stopped session: every unanswered suggestion is closed, nothing approved; approved work and other sessions stay', () => {
  const dir = tmp('stopsugg-');
  seed(dir, { gone: { items: [item(1), parked(2), item(3, { answer: 'manager' }), item(4, { answer: 'yes' }), item(5, { answer: 'no' })] }, other: { items: [parked(1)] } });
  const l = createSuggestions({ stateDir: dir });
  assert.deepEqual(l.closeStopped('gone', 'archived').map((i) => i.n).sort(), [1, 2, 3]);
  assert.deepEqual(l.chipItems().map((i) => i.session), ['other']);
  assert.deepEqual(l.managerItems(), []);
  assert.deepEqual(l.backlog(() => false).map((b) => b.n), [4]);
  assert.match(readFileSync(join(dir, 'suggestions.jsonl'), 'utf8'), /"closed":\[[\d,]+\],"how":"archived"/);
  assert.deepEqual(l.closeStopped('nobody'), []);
});

test('lists show running sessions only, and a twin stays when only the first asker is gone', () => {
  const dir = tmp('stopsugg-live-');
  seed(dir, { ghost: { items: [parked(1), item(2), item(3, { answer: 'manager' })] }, alive: { items: [parked(1)] } });
  const l = createSuggestions({ stateDir: dir });
  const live = (s) => s === 'alive';
  assert.deepEqual(l.chipItems(live).map((i) => i.session), ['alive']);
  assert.deepEqual(l.managerItems(live), []);
  assert.equal(l.chipItems((s) => s === 'ghost').length, 2);   // hidden, not deleted: it is back when the session runs
});

test('server: killing a session closes its open ask, leaves the others, and tells the manager', { timeout: 120_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('stopasks-wire-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', routerShadow: false, wakeShadow: false }));
  const ledger = join(state, 'manager-owner-asks.jsonl');
  writeFileSync(ledger, [ask('Q1', 'manager:stop-me'), ask('Q2', 'manager:keep-me')].join('\n') + '\n');
  seed(state, Object.fromEntries(['stop-me', 'keep-me', 'ghost'].map((s, k) => [s, { items: [parked(k + 1)] }])));
  const socket = `stopasks${process.pid}`, tmuxBin = join(bin, 'tmux');
  reapTmuxWhenGone(socket);   // a cut-off run never reaches after(): the server is ended once this process is gone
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
  await waitServer(url, () => log, { child });
  const open = async () => (await (await fetch(`${url}/api/owner-asks`)).json()).asks.map((a) => a.id).sort();
  assert.deepEqual(await open(), ['Q1', 'Q2']);
  const listed = async () => (await (await fetch(`${url}/api/suggestions/owner`)).json()).items.map((i) => i.session).sort();
  assert.deepEqual(await listed(), ['keep-me', 'stop-me']);   // 'ghost' does not run
  const r = await fetch(`${url}/api/sessions/stop-me?confirm=stop-me&by=owner`, { method: 'DELETE', headers: { origin: url } });
  assert.equal(r.status, 200, await r.text());
  assert.deepEqual(await open(), ['Q2']);
  assert.deepEqual(await listed(), ['keep-me']);
  assert.equal(JSON.parse(readFileSync(join(state, 'suggestions.json'), 'utf8')).s['stop-me'].items[0].answer, 'closed');
  const events = existsSync(join(state, 'manager-events.jsonl')) ? readFileSync(join(state, 'manager-events.jsonl'), 'utf8') : '';
  assert.match(events, /stop-me:owner-ask-dropped:Q1/);
});

test('server: every way the owner or the app archives a session drops its asks; an account swap does not', () => {
  const src = readFileSync(join(ROOT, 'server.js'), 'utf8');
  assert.equal((src.match(/dropAsksOfStopped\([^)]*'archived'\)/g) || []).length, 5);   // park button, Mac row, auto-park, Mac row archived in the Claude app, rotation to a successor
  const swap = src.slice(src.indexOf('async function swapClaudeAccount'), src.indexOf('async function swapClaudeAccount') + 1500);
  assert.doesNotMatch(swap, /dropAsksOfStopped/);
});
