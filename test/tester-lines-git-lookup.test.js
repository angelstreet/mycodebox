// Two follow-ups of the focus-projects test (2026-11-30). The tester judges whole "Done when" lines, not the goal check's labels; and a
// Git lookup that fails is not an answer: it must not clear a session's project, which would show another project's items. Fake names only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { createGoalStore, approvedRound, taskPartsOf, taskLinesOf, fullLinesOf } from '../goal-check.js';
import { testerBrief } from '../tester-worker.js';
import { waitServer } from './helpers/wait-server.js';

const LONG = 'On the live dashboard, no item of the other project shows under Needs you or the suggestions list, and an item of this project still does, with a screenshot of each';
const LABELLED = 'The fake page: it loads in both themes';
const PROMPT = `Goal: keep the fake page right\nDone when:\n1. ${LONG}\n   after a reload too.\n2. ${LABELLED}\n\nThen stop.\n`;
const WHOLE = [`${LONG} after a reload too.`, LABELLED];

test('a long, wrapped or labelled "Done when" line reaches the tester brief uncut', () => {
  assert.deepEqual(taskLinesOf(PROMPT), WHOLE);
  assert.deepEqual(taskPartsOf(PROMPT), [LONG.slice(0, 120), 'The fake page'], 'the goal check keeps its short labels');
  const store = createGoalStore({ stateDir: tmp('tester-lines-') });
  store.capture('dev', PROMPT);
  const g = store.get('dev');
  const brief = testerBrief({ id: 'int-fake', task: 'T-fake', repo: 'fake', branch: 'b', session: 'dev', state: 'deployed' }, { goal: g.goal, parts: fullLinesOf(g) });
  assert.ok(brief.includes(`1. ${WHOLE[0]}\n2. ${WHOLE[1]}\n`), brief);
});

test('a numbered list without a "Done when" heading keeps its wrapped lines too', () => {
  assert.deepEqual(taskLinesOf('Do:\n1. first part\n   goes on here\n2. second part\n'), ['first part goes on here', 'second part']);
});

test('a goal stored before the lines were kept takes them from the prompt that gives the same labels, never from another', () => {
  const old = { parts: taskPartsOf(PROMPT) };
  assert.deepEqual(fullLinesOf(old, ['', 'Done when:\n1. something else\n2. and more\n', PROMPT]), WHOLE);
  assert.deepEqual(fullLinesOf(old, ['Done when:\n1. something else\n']), old.parts);
  assert.deepEqual(fullLinesOf(null, [PROMPT]), []);
});

test('a suggestions round stored before the lines were kept is rebuilt from the ledger items, and left short when two could be it', async () => {
  const store = createGoalStore({ stateDir: tmp('tester-round-') });
  const items = [{ n: 1, text: `Fake fix: ${LONG}` }, { n: 2, text: 'Keep the **fake** page' }];
  await approvedRound({ goals: store, gate: { closedAt: async () => null, drop: async () => {} }, ledger: { newRound() {} }, name: 'dev', approved: items });
  const { lines, ...old } = store.get('dev');
  assert.equal(lines[0], `suggestion 1 - Fake fix - ${LONG}`);
  assert.deepEqual(fullLinesOf(old, [''], items), lines);
  assert.deepEqual(fullLinesOf(old, [''], [...items, { n: 1, text: `${items[0].text} and something else` }]), [old.parts[0], lines[1]]);
  assert.deepEqual(fullLinesOf(old, [''], undefined), old.parts);
});

// ---- the real server, with a git that can be told to fail ----
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const which = (c) => { try { return execFileSync('sh', ['-c', `command -v ${c}`]).toString().trim(); } catch { return ''; } };
const cleanups = [];
after(() => cleanups.forEach((fn) => { try { fn(); } catch { /* gone */ } }));

test('server: a failed Git lookup keeps another project hidden and its held notice unsent; Git saying "no repository" clears it', { timeout: 200_000, skip: !which('tmux') && 'no tmux' }, async () => {
  const base = tmp('git-lookup-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin'), work = join(home, 'work'), mode = join(base, 'git-mode');
  [state, home, bin, work].forEach((d) => mkdirSync(d, { recursive: true }));
  const setMode = (m) => writeFileSync(mode, `${m}\n`);
  const git = which('git');
  writeFileSync(join(bin, 'git'), `#!/bin/sh
read m < '${mode}'
case "$m:$*" in
  broken:*rev-parse*) echo 'fatal: unable to read the index' >&2; exit 128 ;;
  remote-broken:*rev-parse*) printf '%s\\n%s\\n%s\\nmain\\n' '${work}' '${work}/.git' '${work}/.git'; exit 0 ;;
  remote-broken:*get-url*) echo 'fatal: unable to read config file' >&2; exit 128 ;;
  none:*rev-parse*) echo 'fatal: not a git repository (or any of the parent directories): .git' >&2; exit 128 ;;
esac
exec '${git}' "$@"
`);
  chmodSync(join(bin, 'git'), 0o755);
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', ownerStopTriage: 'off', routerShadow: false, wakeShadow: false,
    focusProjects: { on: true, projects: ['mycodebox'] } }));
  const socket = `gitlookup${process.pid}`, tmuxBin = join(bin, 'tmux');
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${which('tmux')} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'live-other', '-c', work, 'sleep 300']);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  cleanups.push(() => rmSync(join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, socket), { force: true }));

  const jsonl = (file) => (existsSync(join(state, file)) ? readFileSync(join(state, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const known = () => JSON.parse(readFileSync(join(state, 'session-projects.json'), 'utf8'));
  const delivered = () => jsonl('manager-events.jsonl').filter((e) => e.key === 'live-other:needs-manager');

  // after a restart the first lookup of each session is the one that counts: it fails here
  for (const failing of ['broken', 'remote-broken']) {
    setMode(failing);
    writeFileSync(join(state, 'session-projects.json'), JSON.stringify({ 'live-other': 'otherapp' }));
    writeFileSync(join(state, 'manager-events-parked.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), key: 'live-other:needs-manager', kind: 'needs-manager', session: 'live-other', title: 't', body: 'held' })}\n`);
    const port = await freePort(), url = `http://127.0.0.1:${port}`;
    const env = { PATH: `${bin}:${process.env.PATH}`, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin,
      GHOSTY_NO_UI_REVIEW_NIGHTLY: '1', TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), TICK_MS: '500' };
    const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    cleanups.push(() => child.kill('SIGKILL'));
    let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
    await waitServer(url, () => log);
    const row = async () => (await (await fetch(`${url}/api/sessions`)).json()).status['live-other'];
    await sleep(13000);   // past the 10 s re-read of the folder
    const hidden = await row();
    assert.equal(hidden?.outOfFocus, true, `${failing}: ${JSON.stringify(hidden)}\n${log.slice(-2000)}`);
    assert.deepEqual(known(), { 'live-other': 'otherapp' }, failing);
    assert.equal(jsonl('manager-events-parked.jsonl').length, 1, failing);
    assert.deepEqual(delivered(), [], failing);

    if (failing === 'remote-broken') {   // the lookup now works and finds no project: the old one is forgotten, the notice goes out
      setMode('none');
      let v;
      for (let i = 0; i < 120 && !(delivered().length && !(v = await row()).outOfFocus); i++) await sleep(500);
      assert.equal((await row()).outOfFocus, undefined);
      assert.deepEqual(known(), {});
      assert.equal(delivered().length, 1);
    }
    child.kill('SIGKILL');
    await new Promise((r) => (child.exitCode !== null || child.signalCode ? r() : child.once('exit', r)));
  }
});
