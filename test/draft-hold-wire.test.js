// Who counts as the owner for the draft hold, through the real server: an isolated tmux socket, a stand-in agent whose box holds typed text,
// a temp state folder. No live session is touched. A script that posts without a name once typed onto a person's text (2026-11-30).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { BROWSER_UA } from './helpers/dashboard.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: a nameless send is held on a typed draft unless the dashboard itself sent it; the dashboard and by:"owner" type as before', { timeout: 120_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('hold-wire-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin'), got = join(base, 'got');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: false, aiTriage: 'off', routerShadow: false, wakeShadow: false, managerSessions: ['box'] }));
  // an open owner question, so the voice route has something to answer (its answer is typed into the manager's pane: the box)
  writeFileSync(join(state, 'manager-owner-asks.jsonl'), `${JSON.stringify({ id: 'Q1', state: 'open', at: new Date().toISOString(), session: 'asker', question: 'Which colour for the card?', options: ['Blue', 'Red'], floor: 'owner_fact' })}\n`);
  const socket = `holdwire${process.pid}`, tmuxBin = join(bin, 'tmux');
  reapTmuxWhenGone(socket);   // a cut-off run never reaches after(): the server is ended once this process is gone
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  // the box always shows a person's unsent text (or $1, the prompt row); every line that is submitted is logged
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
row="\${1:-❯ half written note}" log="\${2:-${got}}"
box() { clear; if [ -n "\${3:-}" ]; then printf '%b\\n' "$row"; return; fi; printf '\\033[38;5;244m──────────────────────────────\\033[39m\\n%b\\n──────────────────────────────\\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\\n' "$row"; }
box
while IFS= read -r line; do printf '%s\\n' "$line" >> "$log"; box; done
`);
  chmodSync(join(bin, 'claude'), 0o755);
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'box', '-x', '200', '-y', '50', join(bin, 'claude')]);
  // a draft in Claude's shell mode ('!' and a no-break space), the empty shell box, and typed words that look like a placeholder
  const others = { shell: '!\\0302\\0240\\033[39mecho PERSON-UNSENT', shellempty: '!\\0302\\0240', lookalike: '\\033[39m❯\\0302\\0240Try "fix the tests"',
    mcodelike: '  \\033[1m› \\033[0m Message the team' };
  // a numbered two-line draft as Codex and MiniMax draw their whole screen ($3: print the row alone)
  const screens = { codexnum: '\\033[1m›\\033[0m\\033[39m 1. buy milk\\n  2. call Bob\\n\\n  model high · ~/work\\n  ? for shortcuts',
    mcodenum: '  ──────────────────────────────\\n  \\033[1m› \\033[0m\\033[39m 1. buy milk\\n     2. call Bob\\n  ──────────────────────────────\\n  work │ Full access' };
  for (const [name, row] of Object.entries(others)) execFileSync(tmuxBin, ['new-session', '-d', '-s', name, '-x', '200', '-y', '50', join(bin, 'claude'), row, join(base, `got-${name}`)]);
  for (const [name, row] of Object.entries(screens)) execFileSync(tmuxBin, ['new-session', '-d', '-s', name, '-x', '200', '-y', '50', join(bin, 'claude'), row, join(base, `got-${name}`), 'screen']);
  Object.assign(others, screens);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem') };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(url, () => log, { child });
  await sleep(1500);
  const post = (body, agent, { origin = url, path = '/api/send/box' } = {}) => new Promise((done, fail) => {
    const r = request(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}), 'user-agent': agent } }, (res) => {
      let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => done({ status: res.statusCode, body: JSON.parse(t) }));
    });
    r.on('error', fail); r.end(JSON.stringify(body));
  });
  const submitted = async () => { await sleep(1500); return existsSync(got) ? readFileSync(got, 'utf8').split('\n').filter(Boolean) : []; };

  for (const name of Object.keys(others)) {
    const path = `/api/send/${name}`;
    assert.equal((await post({ key: 'Enter' }, 'curl/8.0', { path })).status, 409, `${name}: a nameless Enter runs the person's text`);
    assert.equal((await post({ keys: 'appended by the manager', by: 'manager-agent' }, BROWSER_UA, { path })).body.held, 'draft', name);
    assert.equal((await post({ keys: 'appended when idle', when: 'idle' }, 'curl/8.0', { path })).body.queued, true, name);
    assert.equal((await post({ keys: 'appended by nobody' }, 'curl/8.0', { path })).body.held, 'draft', name);
  }
  await sleep(1500);
  for (const name of Object.keys(others)) assert.equal(existsSync(join(base, `got-${name}`)), false, `${name}: nothing was typed or submitted`);
  for (const e of (await (await fetch(`${url}/api/send-queue`)).json()).entries) await fetch(`${url}/api/send-queue/${e.id}`, { method: 'DELETE' });
  // what manager-watch.sh and manager-fresh.sh sent: an Origin header, curl, no name
  for (const keys of ['Watchdog nudge', '/exit']) assert.equal((await post({ keys }, 'curl/8.0')).body.held, 'draft', keys);
  assert.equal((await post({ key: 'Enter' }, 'curl/8.0')).status, 409);
  // the other ways a nameless caller can look: no Origin at all, a copied browser user agent, a headless browser
  assert.equal((await post({ keys: 'plain curl' }, 'curl/8.0', { origin: null })).body.held, 'draft');
  assert.equal((await post({ keys: 'copied user agent' }, BROWSER_UA, { origin: null })).body.held, 'draft');
  assert.equal((await post({ keys: 'headless run' }, 'Mozilla/5.0 HeadlessChrome/141.0.0.0')).body.held, 'draft');
  // the queue is full (5) now: more is refused, never typed
  assert.equal((await post({ keys: 'one too many' }, 'curl/8.0')).status, 409);
  assert.equal((await post({ key: 'Enter' }, BROWSER_UA, { origin: null })).status, 409);
  const queue = async () => (await (await fetch(`${url}/api/send-queue?session=box`)).json()).entries;
  const emptyQueue = async () => { for (const e of await queue()) await fetch(`${url}/api/send-queue/${e.id}`, { method: 'DELETE' }); };
  assert.deepEqual([...new Set((await queue()).map((e) => e.by))], ['unnamed']);
  await emptyQueue();
  assert.equal((await post({ keys: 'from the manager', by: 'manager-agent' }, BROWSER_UA)).body.held, 'draft', 'a named sender is held whatever it runs on');
  // send-many, same rule per session
  const many = await post({ sessions: ['box'], keys: 'nameless to many' }, 'curl/8.0', { path: '/api/send-many' });
  assert.equal(many.body.results[0].held, 'draft', JSON.stringify(many.body));
  // when:"idle" from a nameless caller is queued under "unnamed", so its delivery is held too
  assert.deepEqual([...new Set((await queue()).map((e) => e.by))].sort(), ['manager-agent', 'unnamed']);
  await emptyQueue();
  const idle = await post({ keys: 'later please', when: 'idle' }, 'curl/8.0');
  assert.equal(idle.body.queued, true, JSON.stringify(idle.body));
  assert.deepEqual((await queue()).map((e) => e.by), ['unnamed']);
  assert.deepEqual(await submitted(), []);
  // a nameless script is not recorded as the owner anywhere, and cannot accept a result in the owner's place
  assert.equal((await post({ keys: 'final, stop here', accept_final: true }, 'curl/8.0')).status, 403);
  // the voice route: a script is refused on a draft; the dashboard's own answer is typed
  const voice = { id: 'ask:Q1', option: 1, confirm: true };
  const scripted = await post(voice, 'curl/8.0', { path: '/api/voice/answer' });
  assert.equal(scripted.status, 409, JSON.stringify(scripted.body));
  assert.match(scripted.body.error, /unsent text/);
  assert.deepEqual(await submitted(), []);
  const spoken = await post(voice, BROWSER_UA, { path: '/api/voice/answer' });
  assert.equal(spoken.body.status, 'sent', JSON.stringify(spoken.body));
  assert.equal((await post({ keys: 'typed on the dashboard' }, BROWSER_UA)).body.held, undefined);
  assert.equal((await post({ keys: 'typed by the owner tool', by: 'owner' }, 'curl/8.0')).body.held, undefined);
  const lines = await submitted();
  assert.equal(lines.length, 3, JSON.stringify(lines));
  assert.match(lines.join('|'), /Answer: Q1 1.*typed on the dashboard.*typed by the owner tool/);
  const logged = readFileSync(join(state, 'stalls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === 'send');
  assert.deepEqual(logged.map((e) => e.by), ['owner-voice', 'owner', 'owner']);
});
