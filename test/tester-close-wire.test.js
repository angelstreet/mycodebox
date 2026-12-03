// A builder (approved suggestions) is released only after an accepted done: what a unit test cannot see is how the real server answers that,
// from the goal gate, the accepted-final record and the done text on the pane. Isolated tmux socket, stand-in panes, temp state folder.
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

const GOAL = 'build the approved item';
const CLEAN = 'Verification:\n  1. pass - npm test green, 3/3\n\n  STATUS: done - built it · closing review: docs none needed · leftovers none · unverified none · bugs: none';
const OPEN = 'STATUS: done - built it · closing review: docs none needed · leftovers none · unverified desktop app · bugs: none';

let boots = 0;
// Starts one stand-in pane per session and a real server over a temp state folder. `late` panes are started by the caller.
async function boot(sessions, { closeAfterMs, late = [] }) {
  const base = tmp('tclose-wire-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [join(state, 'tester'), home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  const ago = (min) => Date.now() - min * 60e3, iso = (min) => new Date(ago(min)).toISOString();
  const names = Object.keys(sessions);
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: false, aiTriage: 'off', suggestionTriage: 'off', ownerStopTriage: 'off', routerShadow: false, wakeShadow: false }));
  writeFileSync(join(state, 'goals.json'), JSON.stringify(Object.fromEntries(names.map((n) => [n, { goal: GOAL, parts: [], source: 'suggestions', at: iso(120) }]))));
  // as the goal check leaves it after an accepted done and its reflection question
  writeFileSync(join(state, 'goal-check.json'), JSON.stringify({ reflectSince: 1, s: Object.fromEntries(names.filter((n) => sessions[n].accepted)
    .map((n) => [n, { reflect: { at: ago(100), doneAt: ago(101), goal: GOAL, text: 'an-earlier-turn' } }])) }));

  const socket = `tclosewire${process.pid}-${boots += 1}`, tmuxBin = join(bin, 'tmux');
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  // the stand-in agent shows one finished turn and ignores whatever is typed to it
  writeFileSync(join(bin, 'claude'), `#!/bin/bash
stty -echo
printf '● The turn is over.\\n\\n  %s\\n\\n✻ Crunched for 4s\\n\\n' "$(cat "$1")"
printf '──────────────────────────────\\n❯ \\n──────────────────────────────\\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\\n'
while read -r line; do :; done
`);
  chmodSync(join(bin, 'claude'), 0o755);
  reapTmuxWhenGone(socket);
  const start = (n) => {
    writeFileSync(join(base, `${n}.txt`), sessions[n].pane);
    execFileSync(tmuxBin, ['new-session', '-d', '-s', n, '-c', base, '-x', '250', '-y', '50', join(bin, 'claude'), join(base, `${n}.txt`)]);
  };
  names.filter((n) => !late.includes(n)).forEach(start);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));

  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin,
    MYCODEBOX_BIN_DIR: join(home, 'bin'), GHOSTY_NO_UI_REVIEW_NIGHTLY: '1', TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), TICK_MS: '1500', STALL_SETTLE_MS: '1000',
    TESTER_CLOSE_TICK_MS: '1000', TESTER_CLOSE_AFTER_MS: String(closeAfterMs) };   // 60 s and 5 min live
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(url, () => log, { child });
  const runs = join(state, 'tester', 'runs.jsonl');
  const rows = () => readFileSync(runs, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const who = (kind) => rows().filter((x) => x.kind === kind).map((x) => x.tester).sort();
  const until = async (ok, what) => { for (let i = 0; i < 60; i++) { if (ok()) return; await sleep(500); } throw new Error(`${what}\n${JSON.stringify(rows())}\n${log.slice(-3000)}`); };
  const finalize = async (n) => (await fetch(`${url}/api/manager/accept-final/${n}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ by: 'manager-agent' }) })).status;

  // true once the server has read the done on each of these panes
  const read = async (which = names) => { const { status = {} } = await (await fetch(`${url}/api/sessions`)).json(); return which.every((n) => status[n]?.state === 'done' && /STATUS: done/.test(JSON.stringify(status[n].stall || ''))); };
  const ready = async (which) => { for (let i = 0; i < 60; i++) { if (await read(which)) return; await sleep(500); } throw new Error(`not read as done: ${which || names}\n${log.slice(-3000)}`); };
  // all at once, in the order of `sessions`. Each verdict is older than the 1 h fallback
  const judge = () => writeFileSync(runs, names.map((n, i) => JSON.stringify({ at: iso(90), kind: 'verdict', by: n, request: `int-${i}`, task: 'T-261130-abc123', mode: 'live', verdict: 'pass' })).join('\n') + '\n');
  // as the close pass leaves it when it first holds each session back
  const hold = (min) => writeFileSync(runs, names.map((n, i) => JSON.stringify({ at: iso(min), kind: 'close-unaccepted', tester: n, request: `int-${i}`, task: 'T-261130-abc123' })).join('\n') + '\n', { flag: 'a' });
  return { ready, judge, hold, state, who, until, finalize, start };
}

test('server: a builder is released only on an accepted done or a final record, judged on the done on its pane', { timeout: 120_000, skip: !hasTmux && 'no tmux' }, async () => {
  const sessions = {
    'tester-released': { pane: CLEAN, accepted: true },
    'tester-refused': { pane: OPEN, accepted: true },       // accepted once, the done on screen now is not
    'tester-unaccepted': { pane: CLEAN, accepted: false },  // a done line that no check accepted
    'tester-final': { pane: OPEN, accepted: true },         // as refused, then recorded as final
    'tester-final-only': { pane: CLEAN, accepted: false },  // as unaccepted, then recorded as final: only the record releases it
  };
  const { ready, judge, who, until, finalize } = await boot(sessions, { closeAfterMs: 1000 });
  // no verdict yet, so nothing is judged until the server has read the done on every pane (no race with the close pass on a busy host)
  await ready();
  assert.equal(await finalize('tester-final'), 200);
  assert.equal(await finalize('tester-final-only'), 200);
  // the release first: the sessions after it are judged right after a close, when the idle route and the refused check have no current
  // poll. The verdicts are old enough for the 1 h fallback, so only the acceptance can hold them
  judge();
  await until(() => who('closed').length >= 3 && who('close-unaccepted').length >= 2, 'the first close pass');
  assert.deepEqual(who('closed'), ['tester-final', 'tester-final-only', 'tester-released']);
  assert.deepEqual(who('close-unaccepted'), ['tester-refused', 'tester-unaccepted']);

  // later passes keep holding them
  await sleep(10_000);
  assert.deepEqual(who('closed'), ['tester-final', 'tester-final-only', 'tester-released']);

  assert.equal(await finalize('tester-refused'), 200);
  await until(() => who('closed').length === 4, 'recorded as final: released');
  assert.deepEqual(who('closed'), ['tester-final', 'tester-final-only', 'tester-refused', 'tester-released']);
});

test('server: right after a close, the next session still gets its idle wait', { timeout: 150_000, skip: !hasTmux && 'no tmux' }, async () => {
  const wait = 25_000;
  const { ready, judge, who, until, start } = await boot({ 'tester-idle': { pane: CLEAN, accepted: true }, 'tester-fresh': { pane: CLEAN, accepted: true } },
    { closeAfterMs: wait, late: ['tester-fresh'] });
  await ready(['tester-idle']);
  await sleep(wait);
  const started = Date.now();
  start('tester-fresh');
  await ready(['tester-idle', 'tester-fresh']);
  judge();
  await until(() => who('closed').includes('tester-idle'), 'the idle one is released');
  await sleep(4000);   // more close passes, still inside the fresh one's wait
  assert.ok(Date.now() - started < wait, 'checked too late to tell');
  assert.deepEqual(who('closed'), ['tester-idle']);
  await until(() => who('closed').includes('tester-fresh'), 'released once its own wait is over');
  assert.ok(Date.now() - started >= wait - 2000);
});

test('server: the unaccepted alert says the busy host delayed the done check, from the done check\'s own record', { timeout: 120_000, skip: !hasTmux && 'no tmux' }, async () => {
  const ago = (min) => Date.now() - min * 60e3;
  const { ready, judge, hold, until, state } = await boot({ 'tester-busy': { pane: CLEAN, accepted: false }, 'tester-quiet': { pane: CLEAN, accepted: false } }, { closeAfterMs: 1000 });
  await ready();
  // held 3 h ago (past the 2 h the harness waits); one of the two also had its checks held back by load since its goal (2 h old)
  writeFileSync(join(state, 'done-check.json'), JSON.stringify({ told: {}, loadHeld: { 'tester-busy': [ago(100), ago(95)], 'tester-quiet': [ago(200)] } }));
  judge();
  hold(180);
  const alerts = () => { try { return readFileSync(join(state, 'manager-events.jsonl'), 'utf8').split('\n').filter((l) => l.includes('"tester-unaccepted:')).map((l) => JSON.parse(l)); } catch { return []; } };
  await until(() => alerts().length >= 2, 'both alerts');
  const body = (n) => alerts().find((e) => e.key.startsWith(`tester-unaccepted:${n}:`)).body;
  assert.match(body('tester-busy'), /busy host delayed the done check: held 2 time\(s\), \d\d:\d\d-\d\d:\d\d UTC/);
  assert.match(body('tester-busy'), /accept_final\.$/);   // not cut at the event's 300 characters
  assert.doesNotMatch(body('tester-quiet'), /busy/);     // a hold from before this goal is not its delay
});
