// Accepted final through the real server (the wiring a unit test cannot see): an isolated tmux socket, a stand-in agent pane that ends a turn on a
// needs-owner line each time it is typed to, a temp state folder. No live session is touched.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, appendFileSync, mkdirSync, readFileSync, chmodSync, existsSync, rmSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';
import { NEXT_MESSAGE } from './helpers/stand-in.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: accept_final on the manager send keeps the session quiet, a later task message reopens it', { timeout: 340_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('final-wire-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', routerShadow: false, wakeShadow: false, ownerStopTriage: 'off' }));
  // a lane repo with an empty origin: a request for a branch that is not on it comes back `returned`, before any deploy
  const origin = join(base, 'origin.git'), clone = join(base, 'clone');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, clone], { stdio: 'ignore' });
  execFileSync('git', ['-C', clone, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init']);
  execFileSync('git', ['-C', clone, 'push', '-q', 'origin', 'HEAD:main']);
  writeFileSync(join(state, 'integration.json'), JSON.stringify({ settleMs: 0, repos: { scratch: { clone } } }));
  const socket = `finalwire${process.pid}`, tmuxBin = join(bin, 'tmux');
  reapTmuxWhenGone(socket);   // a cut-off run never reaches after(): the server is ended once this process is gone
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  // each message typed to the stand-in agent starts a turn; it works for 4 s and ends on a question for the owner that names the turn (helpers/stand-in.js)
  const turns = join(base, 'turns');
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
${NEXT_MESSAGE}
box() { printf '──────────────────────────────\\n❯ \\n──────────────────────────────\\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\\n'; }
n=0
box
while next_message; do
  [ -z "$line" ] && continue
  echo start >> '${turns}'
  n=$((n+1))
  clear
  for i in 1 2 3 4 5 6 7 8; do printf '\\r\\033[K* Working... (%ss · esc to interrupt)' $i; sleep 0.5; done
  clear
  case "$line" in
    *open-done*) printf '● Turn %s is over.\\n\\n  STATUS: done — x · closing review: docs none needed · leftovers none · unverified desktop app · bugs: none\\n\\n✻ Crunched for 4s\\n\\n' $n ;;
    *) printf '● Turn %s is over.\\n\\n  STATUS: needs-owner: turn-%s needs a credential; 1 = give it / 2 = leave\\n\\n✻ Crunched for 4s\\n\\n' $n $n ;;
  esac
  box
  echo end >> '${turns}'
done
`);
  chmodSync(join(bin, 'claude'), 0o755);
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'partial-session', '-x', '200', '-y', '50', join(bin, 'claude')]);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
    TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), TICK_MS: '500', STALL_SETTLE_MS: '1000',
    GHOSTY_ALERT_DEBOUNCE_MS: '2000' };   // 60 s live. "reopened: it asks again" below fails on a quick run if this is not honoured
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(`${url}`, () => log, { child });
  await sleep(4000);   // ghosty alerts on changes, never on first sight
  const post = async (path, body) => { const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const lines = (f) => (existsSync(join(state, f)) ? readFileSync(join(state, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const asks = () => lines('manager-events.jsonl').filter((e) => e.session === 'partial-session' && ['asks', 'waiting', 'needs-manager'].includes(e.kind));
  const until = async (ok, what) => { for (let i = 0; i < 80; i++) { if (ok()) return; await sleep(500); } throw new Error(`${what}\n${log.slice(-3000)}\n${execFileSync(tmuxBin, ['capture-pane', '-p', '-t', 'partial-session'])}`); };
  const quietStops = () => lines('stalls.jsonl').filter((e) => e.type === 'final_accepted_quiet').length;
  const accepted = async () => (await (await fetch(`${url}/api/manager/accept-final`)).json()).accepted;

  assert.equal((await post('/api/send/partial-session', { keys: 'start the task' })).status, 200);
  await until(() => asks().length === 1, 'control: an open session raises an ask');
  const askedAt = Date.now();

  assert.equal((await post('/api/send/partial-session', { keys: 'x', by: 'integration', accept_final: true })).status, 403);
  assert.equal((await post('/api/send/partial-session', { keys: 'x', by: 'manager-agent', accept_final: true, when: 'idle' })).status, 400);
  assert.equal((await post('/api/manager/accept-final/partial-session', {})).status, 400);
  assert.equal((await post('/api/manager/accept-final/nobody', { by: 'manager-agent' })).status, 404);
  assert.deepEqual(await accepted(), {});
  await sleep(Math.max(0, askedAt + 2500 - Date.now()));   // past the alert debounce, else "no new ask" would prove nothing

  assert.equal((await post('/api/send/partial-session', { keys: 'Manager decision: the partial result is final. Stop here.', by: 'manager-agent', accept_final: true })).status, 200);
  await until(() => quietStops() === 1, 'the stop after the acceptance is journalled as quiet');
  await sleep(3000);
  assert.equal(asks().length, 1, 'no new ask for an accepted session');
  assert.equal((await accepted())['partial-session'].by, 'manager-agent');
  const feed = await (await fetch(`${url}/api/push/feed?since=0`)).json();
  assert.equal(feed.items.filter((x) => /turn-2/.test(x.body)).length, 0, 'the owner was not pushed either');

  assert.equal((await post('/api/send/partial-session', { keys: 'New task: do one more thing', by: 'manager-agent' })).status, 200);
  assert.deepEqual(await accepted(), {});
  await until(() => asks().length === 2, 'reopened: it asks again');

  // owner 2026-12-06: an acceptance types nothing to the session (the done and the done-check reply are the one ping-pong)
  const startsBefore = readFileSync(turns, 'utf8').split('\n').filter((l) => l === 'start').length;
  assert.equal((await post('/api/manager/accept-final/partial-session', { by: 'manager-agent', note: 'recorded without a message' })).status, 200);
  await sleep(3000);
  assert.equal(readFileSync(turns, 'utf8').split('\n').filter((l) => l === 'start').length, startsBefore, 'the acceptance typed nothing into the session');
  await sleep(3000);
  assert.equal((await fetch(`${url}/api/manager/accept-final/partial-session?by=manager-agent`, { method: 'DELETE' })).status, 200);
  assert.deepEqual(await accepted(), {});

  // 2026-11-30: a tester reopens the task of an accepted session. The record goes, so the stop on the new work reaches the manager.
  await sleep(3000);
  const quietBefore = quietStops();
  assert.equal((await post('/api/send/partial-session', { keys: 'Final, stop here.', by: 'manager-agent', accept_final: true })).status, 200);
  await until(() => quietStops() === quietBefore + 1, 'the accepted stop is quiet');
  const asked = asks().length;
  await sleep(3000);
  assert.equal(asks().length, asked, 'the unchanged accepted stop raises nothing');
  mkdirSync(join(state, 'tester'), { recursive: true });
  writeFileSync(join(state, 'tester', 'runs.jsonl'), JSON.stringify({ kind: 'run', request: 'int-wire', task: 'T-261130-abc123', repo: 'mycodebox', developer: 'partial-session', tester: 'tester-wire', mode: 'live', lineTexts: ['x is live'] }) + '\n');
  const verdict = await post('/api/tester/verdict', { request: 'int-wire', verdict: 'reopen', line: 1, by: 'tester-wire', proof: 'line 1 is not met on live dev' });
  assert.equal(verdict.body.reopened, true, JSON.stringify(verdict.body));
  assert.deepEqual(await accepted(), {});
  await until(() => asks().length === asked + 1, 'the stop after the tester reopen is a new ask');

  // a merge returned before any deploy reopens no task, yet asks for a fix: the real lane's notice lifts the record
  await sleep(6000);
  assert.equal((await post('/api/send/partial-session', { keys: 'Final, stop here.', by: 'manager-agent', accept_final: true })).status, 200);
  await sleep(6000);
  assert.ok((await accepted())['partial-session']);
  const res = await fetch(`${url}/api/integration/requests`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ghosty-reporter-token': readFileSync(join(state, 'reporter.token'), 'utf8').trim() },
    body: JSON.stringify({ repo: 'scratch', branch: 'feat/not-pushed', session: 'partial-session', task: 'T-261130-def456' }) });
  const merge = { status: res.status, body: await res.text() };
  assert.ok(merge.status < 300, JSON.stringify(merge));
  await until(() => lines('accepted-final.jsonl').some((e) => e.type === 'reopened' && /^integration int-\w+ returned$/.test(e.why || '')), 'the returned merge lifts the record');
  assert.deepEqual(await accepted(), {});

  // a tester holds a line on that returned part: nothing is reopened, so only the "lines on hold" notice can lift the record
  const returnedId = JSON.parse(merge.body).id;
  await sleep(6000);
  assert.equal((await post('/api/send/partial-session', { keys: 'Final, stop here.', by: 'manager-agent', accept_final: true })).status, 200);
  await sleep(6000);
  assert.ok((await accepted())['partial-session']);
  const askedBeforeHold = asks().length;
  appendFileSync(join(state, 'tester', 'runs.jsonl'), JSON.stringify({ kind: 'run', request: 'int-wire-held', task: 'T-261130-def456', repo: 'mycodebox', developer: 'partial-session', tester: 'tester-wire', mode: 'live', lineTexts: ['y is live'] }) + '\n');
  const hold = await post('/api/tester/verdict', { request: 'int-wire-held', verdict: 'pass', waiting: '1', by: 'tester-wire', proof: 'line 1 waits on the returned part' });
  assert.equal(hold.status, 200, JSON.stringify(hold.body));
  assert.equal(hold.body.reopened, false);
  assert.deepEqual(await accepted(), {});
  const lifted = lines('accepted-final.jsonl').filter((e) => e.type === 'reopened').at(-1);
  assert.equal(lifted.by, 'tester');
  assert.equal(lifted.why, `task T-261130-def456: tester holds lines on ${returnedId}, to be fixed`);
  await until(() => asks().length === askedBeforeHold + 1, 'the stop after the on-hold notice is a new ask');

  // 2026-11-29: a done line with open items. The manager's event names the call, and its typed answer must say whether it accepts.
  // A notice still on its way would end a later turn over this stop: type only once the stand-in has had no turn for a while.
  await sleep(6000);
  for (const t0 = Date.now(); Date.now() - statSync(turns).mtimeMs < 10_000; await sleep(500)) assert.ok(Date.now() - t0 < 60_000, 'the stand-in agent goes quiet');
  assert.equal((await post('/api/send/partial-session', { keys: 'open-done' })).status, 200);
  const openAsk = () => lines('manager-events.jsonl').find((e) => e.key === 'partial-session:needs-manager' && /unverified desktop app/.test(e.body));
  await until(() => openAsk(), 'the done-with-open stop is a manager item');
  assert.match(openAsk().body, /accept-final\/partial-session \{"by":"manager-agent"\}/);
  const refused = await post('/api/send/partial-session', { keys: 'Accepted, stop here.', by: 'manager-agent' });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /accept_final/);
  assert.equal((await post('/api/send/partial-session', { keys: 'Accepted, stop here.', by: 'manager-agent', accept_final: true })).status, 200);
  assert.equal((await accepted())['partial-session'].by, 'manager-agent');
});
