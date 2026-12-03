// bug-b1fc499a: the suggestion sweep must run on a dashboard that restarts more often than its 5-min period, without repeating itself.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, chmodSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { createSuggestions } from '../suggestions.js';
import { createSuggestionTriage } from '../suggestion-triage.js';
import { createSuggestionSweep, SWEEP_PERIOD_MS, SWEEP_START_MS } from '../suggestion-sweep.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';

// a dashboard's timers on a fake clock: up(ms) runs what comes due in that uptime, then the process is gone with its timers
function clock() {
  let t = Date.parse('2026-11-30T20:00:00Z'), timers = [];
  return {
    now: () => t,
    setTimer: (fn, ms) => { const x = { fn, at: t + ms }; timers.push(x); return x; },
    clearTimer: (x) => { timers = timers.filter((y) => y !== x); },
    async up(ms) {
      const end = t + ms;
      for (;;) {
        const next = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers = timers.filter((x) => x !== next); t = next.at; next.fn();
        await new Promise((r) => setImmediate(r));
      }
      t = end;
    },
    exit() { timers = []; },
  };
}

test('the sweep runs shortly after a start, then every period', async () => {
  const c = clock(), stateDir = tmp('sweep-'), runs = [];
  createSuggestionSweep({ stateDir, steps: [() => runs.push(c.now())], now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer }).start();
  const t0 = c.now();
  await c.up(SWEEP_START_MS);
  assert.deepEqual(runs, [t0 + SWEEP_START_MS]);
  await c.up(2 * SWEEP_PERIOD_MS);
  assert.deepEqual(runs.map((r) => r - runs[0]), [0, SWEEP_PERIOD_MS, 2 * SWEEP_PERIOD_MS]);
});

test('restarts every 2 minutes: the sweep still runs, never more often than the period', async () => {
  const c = clock(), stateDir = tmp('sweep-'), runs = [];
  for (let i = 0; i < 15; i++) {   // 30 minutes, no uptime reaches the period
    createSuggestionSweep({ stateDir, steps: [() => runs.push(c.now())], now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer }).start();
    await c.up(2 * 60000);
    c.exit();
  }
  assert.ok(runs.length >= 4, `ran ${runs.length} times`);
  for (let i = 1; i < runs.length; i++) assert.ok(runs[i] - runs[i - 1] >= SWEEP_PERIOD_MS, `${runs[i] - runs[i - 1]} ms apart`);
});

test('one run at a time: a slow step is not started again, and holds no other step', async () => {
  const c = clock(), stateDir = tmp('sweep-');
  let slow = 0, quick = 0, release;
  const sweep = createSuggestionSweep({ stateDir, steps: [() => { slow++; return new Promise((r) => { release = r; }); }, async () => { throw new Error('boom'); }, () => { quick++; }],
    now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, log: {} });
  sweep.start();
  await c.up(3 * SWEEP_PERIOD_MS);
  assert.deepEqual([slow, quick], [1, 1]);
  const a = sweep.run();
  assert.equal(sweep.run(), a);
  release(); await a;
  await c.up(SWEEP_PERIOD_MS);
  assert.deepEqual([slow, quick], [2, 2]);
});

test('suggestion 1: the 30-min wait after a failed triage survives a restart; a success clears it', async () => {
  const stateDir = tmp('sweep-failed-');
  let t = Date.parse('2026-11-30T20:00:00Z'), calls = 0, answer = { ok: false, error: 'weekly limit' };
  const ledger = createSuggestions({ stateDir, now: () => t });
  ledger.observe('s1', ['Suggestions:', 'Worth doing:', '1. add a unit test for two catch-ups at once',
    'STATUS: needs-manager: improvement suggestions above, nothing built — should I do 1?'].join('\n'));
  assert.equal(ledger.openOf('s1').length, 1);
  const boot = () => createSuggestionTriage({ stateDir, ledger, now: () => t, mode: () => 'live', ask: async () => { calls++; return answer; },
    apply: async (name, ds) => { ledger.triaged(name, ds); }, send: async () => {}, log: {} });
  await boot().triage('s1');
  assert.equal(calls, 1);
  for (let i = 0; i < 5; i++) {   // five restarts, 5 min apart: each runs the sweep, none calls the model
    t += 5 * 60000;
    const tri = boot();
    assert.deepEqual(tri.sweep(), []);
    assert.equal(tri.pending('s1'), false);
  }
  assert.equal(calls, 1);
  t += 5 * 60000;   // 30 min after the failure
  answer = { ok: true, text: '1: YES - cheap test' };
  const tri = boot();
  assert.deepEqual(tri.sweep(), ['s1']);
  await tri.triage('s1');
  assert.equal(calls, 2);
  assert.deepEqual(JSON.parse(readFileSync(join(stateDir, 'suggestion-triage-failed.json'), 'utf8')), {});
});

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const cleanups = [];
after(() => cleanups.forEach((f) => { try { f(); } catch { /* gone */ } }));

test('server: the sweep runs at start; restarts repeat no reminder and no backlog message', { timeout: 120_000, skip: !hasTmux && 'no tmux' }, async () => {
  const base = tmp('sweep-wire-'), state = join(base, 'state'), home = join(base, 'home'), bin = join(base, 'bin');
  [state, home, bin].forEach((d) => mkdirSync(d, { recursive: true }));
  // triage off: no model is called; reminders and backlog messages still go out
  writeFileSync(join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', routerShadow: false, wakeShadow: false }));
  const at = Date.now() - 4 * 3600000;
  const yes = (n, text) => ({ n, tier: 'worth', text, at, answer: 'yes', by: 'owner', answeredAt: at });
  writeFileSync(join(state, 'suggestions.json'), JSON.stringify({ since: at - 1000, s: {
    'mac:demo': { items: [yes(1, 'add a test for the menu')] }, 'gone-session': { items: [yes(2, 'log the retries')] } } }));
  const socket = `sweepwire${process.pid}`, tmuxBin = join(bin, 'tmux');
  reapTmuxWhenGone(socket);   // a cut-off run never reaches after(): the server is ended once this process is gone
  writeFileSync(tmuxBin, `#!/bin/sh\nexec ${execFileSync('sh', ['-c', 'command -v tmux']).toString().trim()} -L ${socket} "$@"\n`); chmodSync(tmuxBin, 0o755);
  cleanups.push(() => execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }));
  execFileSync(tmuxBin, ['new-session', '-d', '-s', 'zz-sweep-idle', 'sleep 600']);   // no tmux server reads as a failed list
  const read = (f) => (existsSync(join(state, f)) ? readFileSync(join(state, f), 'utf8') : '');
  const events = () => read('manager-events.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l).key).filter((k) => /^suggestion-(undelivered|orphan):/.test(k)).sort();
  const lastAt = () => { try { return JSON.parse(read('suggestion-sweep.json')).lastAt; } catch { return 0; } };
  const until = async (ok, what, log) => { const t0 = Date.now(); while (!ok()) { assert.ok(Date.now() - t0 < 30000, `${what}\n${log()}`); await sleep(100); } };
  async function boot() {
    const port = await freePort(), url = `http://127.0.0.1:${port}`;
    const env = { PATH: `${bin}:${process.env.PATH}`, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state, TMUX_BIN: tmuxBin, GHOSTY_NO_UI_REVIEW_NIGHTLY: '1',
      TLS_KEY: join(base, 'none.pem'), TLS_CERT: join(base, 'none.pem'), TICK_MS: '500', GHOSTY_SUGGESTION_SWEEP_START_MS: '500' };
    const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    cleanups.push(() => child.kill('SIGKILL'));
    let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
    await waitServer(url, () => log, { child });
    return { log: () => log, stop: () => new Promise((r) => { child.once('exit', r); child.kill('SIGKILL'); }) };
  }
  const want = ['suggestion-orphan:gone-session:2', 'suggestion-orphan:mac:demo:1', 'suggestion-undelivered:mac:demo'];

  // suggestion 2: the event log cannot be written (a directory stands in its place): nothing is marked as sent
  mkdirSync(join(state, 'manager-events.jsonl'));
  const marks = () => { const st = JSON.parse(read('suggestions.json')); return [...Object.values(st.s).flatMap((r) => r.items), ...(st.backlog || [])].filter((i) => i.remindedAt || i.backlogTold || i.told).length; };
  let s = await boot();
  await until(() => /\[manager-events\] append/.test(s.log()), 'no failed write seen', s.log);
  await sleep(1500);
  assert.equal(marks(), 0);
  await s.stop();
  rmSync(join(state, 'manager-events.jsonl'), { recursive: true }); rmSync(join(state, 'suggestion-sweep.json'));

  s = await boot();
  await until(() => events().length === 3, 'no sweep shortly after the start', s.log);
  await sleep(500);   // the marks are saved after the events
  await s.stop();
  assert.deepEqual(events(), want);
  const first = lastAt();
  assert.ok(first);

  s = await boot();   // at once: not due, nothing runs
  await sleep(3000);
  await s.stop();
  assert.equal(lastAt(), first);
  assert.deepEqual(events(), want);

  // a later restart, past the period: it runs again. The event log goes, so its own 6 h dedupe cannot hide a repeat
  rmSync(join(state, 'suggestion-sweep.json')); rmSync(join(state, 'manager-events.jsonl'));
  s = await boot();
  await until(() => lastAt() > first, 'no second sweep', s.log);
  await sleep(3000);
  await s.stop();
  assert.deepEqual(events(), []);
});

test('start steps run shortly after every restart, also when the sweep itself is not due', async () => {
  const c = clock(), stateDir = tmp('sweep-'), sweeps = [], starts = [];
  const boot = () => createSuggestionSweep({ stateDir, steps: [() => sweeps.push(c.now())], startSteps: [() => starts.push(c.now())], now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer }).start();
  boot(); await c.up(60000); c.exit();
  const t1 = c.now(); boot(); await c.up(SWEEP_START_MS);
  assert.deepEqual(starts.slice(1), [t1 + SWEEP_START_MS]);
  assert.equal(sweeps.length, 1);
  await c.up(60000);
  assert.equal(starts.length, 2);   // once per start
});
