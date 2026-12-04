// The REAL server.js: only a person's own prompt may answer open suggestions or set a session's goal (bug-a254f7a6, tester reopen
// 2026-11-30: a `claude -p` run inside a pane reports under that pane's name). Temp state and HOME, private tmux socket: no live state.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createSuggestions, fromPerson } from '../suggestions.js';
import { waitServer } from './helpers/wait-server.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';
import { makeTmp } from '../scripts/tmp-mark.js';
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(makeTmp('ownerwords-'));
const SOCK = `ownerwords-${randomBytes(4).toString('hex')}`;
reapTmuxWhenGone(SOCK);   // a cut-off run never reaches after(): the server is ended once this process is gone
const REAL_TMUX = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';
const TMUX = path.join(TMP, 'tmux-wrapper.sh');
fs.writeFileSync(TMUX, `#!/bin/sh\nexec ${REAL_TMUX} -L ${SOCK} "$@"\n`, { mode: 0o755 });
let child = null;

after(() => {
  try { child?.kill('SIGKILL'); } catch { /* gone */ }
  try { execFileSync(REAL_TMUX, ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* no server */ }
  fs.rmSync(path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, SOCK), { force: true });
  fs.rmSync(TMP, { recursive: true, force: true });
});

const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('fromPerson: only the keyboard, Remote Control, or an older plugin that says nothing', { skip: !hasTmux && 'no tmux' }, () => {
  for (const origin of ['composer', 'bridge', undefined]) assert.equal(fromPerson({ origin, headless: false }), true, String(origin));
  for (const origin of ['sdk', 'scheduled-trigger', 'task-notification', 'peer', 'peer-send-message', 'plugin', 'auto-continuation', 'unclassified', 'coordinator']) assert.equal(fromPerson({ origin }), false, origin);
  assert.equal(fromPerson({ headless: true }), false);
  assert.equal(fromPerson({ headless: true, origin: 'composer' }), false);
});

test('a headless or automatic prompt neither answers suggestions nor sets the goal; a typed one does both', { skip: !hasTmux && 'no tmux' }, async () => {
  const state = path.join(TMP, 'state'), home = path.join(TMP, 'home'), name = 'demo-gate';
  fs.mkdirSync(state, { recursive: true }); fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(state, 'manager.json'), JSON.stringify({ suggestionTriage: 'off', askReply: 'off' }));
  createSuggestions({ stateDir: state }).observe(name, 'Suggestions:\nWorth doing:\n1. Add a retry to the demo job\n2. Rename the demo flag\n\nSTATUS: needs-owner: improvement suggestions above, nothing built — should I do 1 2?');
  execFileSync(TMUX, ['new-session', '-d', '-s', name, 'sleep 600']);
  const port = await freePort(), base = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state,
    TMUX_BIN: TMUX, TLS_KEY: path.join(TMP, 'none.pem'), TLS_CERT: path.join(TMP, 'none.pem') };
  child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(base, () => log, { child });
  const token = fs.readFileSync(path.join(state, 'reporter.token'), 'utf8').trim();
  const send = async (event, sessionId, extra, session = name) => {
    const r = await fetch(`${base}/api/reporter/event`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ghosty-reporter-token': token },
      body: JSON.stringify({ v: 1, event, session, sessionId, at: Date.now(), ...extra }) });
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };
  const read = (f) => { try { return fs.readFileSync(path.join(state, f), 'utf8'); } catch { return ''; } };
  const answered = () => read('suggestions.jsonl').split('\n').filter((l) => l.includes('"answered"'));
  const goal = (s) => JSON.parse(read('goals.json') || '{}')[s]?.goal;
  const other = 'demo-goal';   // no suggestions: its goal can only come from a first prompt
  await send('session.start', 'main', { interactive: true });
  for (const extra of [{ headless: true, origin: 'sdk' }, { headless: false, origin: 'scheduled-trigger' }, { headless: false, origin: 'peer' }, { headless: false, origin: 'unclassified' }]) {
    await send('prompt', extra.headless ? 'child' : 'main', { text: 'yes 1, no 2', synthetic: false, ...extra });
    await send('prompt', extra.headless ? 'child' : 'main', { text: 'Question: should the demo job be rebuilt from scratch this week?', synthetic: false, ...extra }, other);
  }
  await sleep(1000);
  assert.deepEqual(answered(), [], 'no automatic prompt answered');
  assert.equal(goal(name) || goal(other), undefined, 'no automatic prompt became the goal');
  await send('prompt', 'main', { text: 'yes 1, no 2', synthetic: false, headless: false, origin: 'composer' });
  await send('prompt', 'main', { text: 'Please finish the demo job and prove it with a run', synthetic: false, headless: false, origin: 'composer' }, other);
  for (let i = 0; i < 50 && !(answered().length && goal(other)); i++) await sleep(100);
  assert.match(answered().join('\n'), /"by":"owner"/);
  assert.match(goal(other) || '', /finish the demo job/);
  // the child's other events are refused too: its end must not end the pane's session
  assert.equal((await send('session.end', 'child', { headless: true })).ignored, 'headless child');
});
