// What the real server hands the tester worker (the wiring a unit test cannot see): that a developer is building approved suggestions, and
// the "Done when" lines saved with a task. A temp state folder, a throwaway lane repo, testers in dry mode: no session is started.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { makeWorld } from './helpers-lane.js';
import { waitServer } from './helpers/wait-server.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: a builder\'s code gets a tester under another task; a follow-up gets the lines saved with its task', { timeout: 200_000 }, async () => {
  const base = tmp('tester-wire-'), state = join(base, 'state'), home = join(base, 'home');
  [state, home].forEach((d) => mkdirSync(d, { recursive: true }));
  const w = makeWorld();
  for (const b of ['plain', 'built', 'later']) w.branch(b, { [`${b}.js`]: '1\n' });
  const PEER = 'T-261130-aaaaaa', BUILDER = 'tester-0000000001', LINES = ['the approved page shows X', 'the approved log shows Y'];
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: false, aiTriage: 'off', testerWorker: { mode: 'dry', dirs: { 'env-a': w.cfg().clone } } }));
  writeFileSync(join(state, 'integration.json'), JSON.stringify({ settleMs: 0, repos: { 'env-a': w.cfg() } }));
  const at = new Date().toISOString();
  // no task id yet: the lane's first request makes one, which is when the server saves the goal's lines with it
  const goals = { [BUILDER]: { goal: 'build the approved suggestions', parts: LINES, lines: LINES, source: 'suggestions', at },
    'tester-0000000002': { goal: 'test a merge', parts: ['one'], lines: ['one'], source: 'cbsession', at, task: 'T-261130-bbbbbb' } };
  const writeGoals = () => writeFileSync(join(state, 'goals.json'), JSON.stringify(goals));
  writeGoals();
  writeFileSync(join(state, 'tasks.jsonl'), `${JSON.stringify({ at, task: PEER, kind: 'goal', session: 'peer' })}\n`);
  const tmux = join(base, 'tmux');
  writeFileSync(tmux, '#!/bin/sh\nexit 1\n'); chmodSync(tmux, 0o755);   // no tmux server: no live session is seen or touched
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmux,
    MYCODEBOX_BIN_DIR: join(home, 'bin'), GHOSTY_NO_UI_REVIEW_NIGHTLY: '1', TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem') };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(() => child.kill('SIGKILL'));
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  await waitServer(url, () => log, { child });

  const token = readFileSync(join(state, 'reporter.token'), 'utf8').trim();
  const request = async (body) => {
    const r = await fetch(`${url}/api/integration/requests`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ghosty-reporter-token': token }, body: JSON.stringify({ repo: 'env-a', ...body }) });
    const j = await r.json(); assert.equal(r.status, 200, JSON.stringify(j)); return j.id;
  };
  const rows = (f) => (existsSync(join(state, f)) ? readFileSync(join(state, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const runOf = async (id) => {
    for (let i = 0; i < 200; i++) { const x = rows('tester/runs.jsonl').find((r) => r.kind === 'run' && r.request === id); if (x) return x; await sleep(300); }
    throw new Error(`no tester row for ${id}\n${JSON.stringify(rows('tester/runs.jsonl'))}\n${log.slice(-3000)}`);
  };

  // the control goes first: the lane works one at a time, so its notice is handled before the builder's row appears
  const plain = await request({ branch: 'plain', session: 'tester-0000000002', task: PEER });
  const built = await request({ branch: 'built', session: BUILDER, task: PEER });
  assert.equal((await runOf(built)).task, PEER);
  assert.ok(!rows('tester/runs.jsonl').some((r) => r.request === plain), 'an ordinary testing round gets no tester');

  // the builder's own task was made by its first request to the lane; give it one under that task's id, then move the builder on
  await request({ branch: 'built', session: BUILDER });
  const own = rows('tasks.jsonl').find((r) => r.kind === 'goal' && r.session === BUILDER);
  assert.deepEqual(own?.lines, LINES, 'the lines are saved with the task');
  goals[BUILDER] = { goal: 'a later goal', parts: ['a later line'], lines: ['a later line'], source: 'suggestions', at: new Date().toISOString(), task: 'T-261130-cccccc' };
  writeGoals();
  const later = await request({ branch: 'later', session: BUILDER, task: own.task, followUp: true });
  assert.deepEqual((await runOf(later)).lineTexts, LINES);
});
