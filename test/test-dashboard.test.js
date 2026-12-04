// The throwaway dashboard for testers: picks a real login, and leaves nothing behind, also after being killed outright.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { loginOf, reap, parseArgs, checkSeed, checkScreen, start, PREFIX } from '../scripts/test-dashboard.js';
import { testPaceMs } from '../done-check.js';
import { typedDraft } from '../send-journal.js';
import { makeTmp } from '../scripts/tmp-mark.js';
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();

const cfg = { active: 'default', accounts: [{ id: 'default' }, { id: 'a', configDir: '/x/a' }, { id: 'b', configDir: '/x/b' }] };

test('the login is the named account, else the active one, else any logged in; none is an error', () => {
  const only = (...ids) => ({ home: '/h', has: (a) => ids.includes(a.id) });
  assert.deepEqual(loginOf(cfg, only('default', 'a')), { id: 'default', configDir: '/h/.claude' });
  assert.deepEqual(loginOf(cfg, only('b')), { id: 'b', configDir: '/x/b' });
  assert.throws(() => loginOf(cfg, { ...only('b'), id: 'a' }), /not logged in/);
  assert.throws(() => loginOf(cfg, only()), /--no-model/);
});

test('arguments', () => {
  assert.deepEqual(parseArgs(['--no-model', '--session', 'x', '--', 'node', '--no-model']), { sessions: ['x'], account: null, model: false, command: ['node', '--no-model'] });
  assert.deepEqual(parseArgs([]).sessions, ['box']);
  assert.throws(() => parseArgs(['--port', '1']), /unknown argument/);
  assert.equal(parseArgs(['--seed', '/tmp/x']).seed, '/tmp/x');
  assert.throws(() => parseArgs(['--seed']), /unknown argument/);
  assert.equal(parseArgs(['--idle-host']).idleHost, true);
  assert.equal(parseArgs([]).idleHost, undefined);
  const o = parseArgs(['--stops', '--done-check', '5', '--screen', 'a=menu', '--screen', 'b=ask a = b?']);
  assert.deepEqual([o.stops, o.doneCheckSec, o.screens, o.sessions], [true, 5, { a: 'menu', b: 'ask a = b?' }, ['a', 'b']]);
  for (const bad of [['--done-check', '0'], ['--done-check', 'soon'], ['--done-check'], ['--screen', 'menu'], ['--screen']]) assert.throws(() => parseArgs(bad), /unknown argument/, bad.join(' '));
  assert.throws(() => parseArgs(['--screen', 'a=popup']), /unknown screen "popup"/);
  assert.throws(() => checkScreen('ask'), /needs its text/);
});

test('the done check keeps its usual times unless the test setting names seconds', () => {
  for (const v of [undefined, '', '0', '-5', 'soon']) assert.equal(testPaceMs({ GHOSTY_TEST_DONE_CHECK_SEC: v }), null, String(v));
  assert.equal(testPaceMs({ GHOSTY_TEST_DONE_CHECK_SEC: '3' }), 3000);
});

test('reap removes only the dirs of dead runs', () => {
  const root = makeTmp('testdash-reap-');
  const mk = (n, pid) => { const d = join(root, PREFIX + n); mkdirSync(d); writeFileSync(join(d, 'owner.json'), JSON.stringify({ pid, serverPid: null })); return d; };
  const dead = mk('dead', 2 ** 22 + 5), live = mk('live', process.pid);
  assert.deepEqual(reap(root), [dead]);
  assert.equal(existsSync(live), true);
  rmSync(root, { recursive: true, force: true });
});

test('running it: SIGTERM removes the server, the tmux server and the files', { skip: !hasTmux && 'no tmux' }, async () => {
  const child = spawn(process.execPath, ['scripts/test-dashboard.js', '--no-model'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.on('data', (b) => { out += b; }); child.stderr.on('data', (b) => { err += b; });
  for (let i = 0; i < 700 && !out.includes('TEST_DASHBOARD_TMUX='); i++) await new Promise((r) => setTimeout(r, 100));
  const url = /TEST_DASHBOARD_URL=(\S+)/.exec(out)?.[1], tmux = /TEST_DASHBOARD_TMUX=(\S+)/.exec(out)?.[1];
  assert.ok(url && tmux, err);
  assert.match(execFileSync(tmux, ['ls'], { encoding: 'utf8' }), /^box:/);
  const dir = dirname(dirname(tmux));
  child.kill('SIGTERM');
  await new Promise((r) => child.on('exit', r));
  assert.equal(existsSync(dir), false);
  await assert.rejects(fetch(`${url}/api/sessions`));
  assert.throws(() => execFileSync('tmux', ['-L', basename(dir), 'ls'], { stdio: 'pipe' }));
});

test('with a command: it gets the dashboard, its exit code comes back and nothing else is printed after it', { skip: !hasTmux && 'no tmux' }, () => {
  const r = spawnSync(process.execPath, ['scripts/test-dashboard.js', '--no-model', '--', 'sh', '-c', 'curl -sf "$TEST_DASHBOARD_URL/api/health" >/dev/null && echo "$TEST_DASHBOARD_STATE"; exit 3'], { encoding: 'utf8', timeout: 90000 });
  assert.equal(r.status, 3, r.stderr);
  assert.doesNotMatch(r.stderr, /test server stopped|Error/);
  assert.equal(existsSync(dirname(r.stdout.trim())), false);
});

test('a seed is loaded before the server starts, and its manager.json turns on only what it names', { skip: !hasTmux && 'no tmux' }, async () => {
  const seed = makeTmp('testdash-seed-');
  writeFileSync(join(seed, 'suggestions.json'), JSON.stringify({ since: 1, backlog: [], s: { 'mac:zz-seed-aaaaaa': { items: [{ n: 1, text: 'fake seeded item', answer: 'yes', by: 'owner', answeredAt: 1 }] } } }));
  writeFileSync(join(seed, 'manager.json'), JSON.stringify({ ownerStopProceed: 'off', aiTriage: 'dry' }));
  const dash = await start({ model: false, seed });
  try {
    const j = await (await fetch(`${dash.url}/api/suggestions`)).json();
    assert.deepEqual(j.undelivered.map((x) => [x.session, x.n]), [['mac:zz-seed-aaaaaa', 1]]);
    const m = JSON.parse(readFileSync(join(dash.state, 'manager.json'), 'utf8'));
    assert.equal(m.aiTriage, 'dry');
    assert.equal(m.suggestionTriage, 'off');
    assert.equal(m.enabled, false);
  } finally { dash.stop(); rmSync(seed, { recursive: true, force: true }); }
});

test('a seed that is missing, a file, linked or overlapping a live state dir is refused', () => {
  const root = makeTmp('testdash-bad-'), live = join(root, 'state', 'ghosty'), ok = join(root, 'ok');
  for (const d of [join(live, 'sub'), ok]) mkdirSync(d, { recursive: true });
  writeFileSync(join(ok, 'a.json'), '{}');
  assert.ok(checkSeed(ok, [live]));
  assert.throws(() => checkSeed(join(root, 'none'), [live]), /no such directory/);
  assert.throws(() => checkSeed(join(ok, 'a.json'), [live]), /not a directory/);
  symlinkSync(live, join(root, 'alias'));
  for (const bad of [live, join(live, 'sub'), join(root, 'state'), join(root, 'alias')]) assert.throws(() => checkSeed(bad, [live]), /live state dir/, bad);
  symlinkSync(join(ok, 'a.json'), join(ok, 'link.json'));
  assert.throws(() => checkSeed(ok, [live]), /link\.json is not a plain file/);
  rmSync(root, { recursive: true, force: true });
});

test('--idle-host is passed to the test server, and only when asked', { skip: !hasTmux && 'no tmux' }, async () => {
  for (const idleHost of [false, true]) {
    const d = await start({ model: false, idleHost });
    try { assert.equal(readFileSync(`/proc/${d.server.pid}/environ`, 'utf8').split('\0').includes('GHOSTY_TEST_IDLE_HOST=1'), idleHost); }
    finally { d.stop(); }
  }
});

test('the stand-in shows typed text inside its input box, where the draft checks read it, and a sent message leaves it empty', { skip: !hasTmux && 'no tmux' }, async () => {
  const d = await start({ model: false });
  try {
    const tmux = (...a) => execFileSync(d.tmux, a, { encoding: 'utf8' });
    const pane = () => tmux('capture-pane', '-p', '-e', '-t', 'box', '-S', '-60');
    const bare = () => typedDraft(pane())?.replace(/\s+/g, '') ?? null;   // where a long draft wraps depends on the pane width
    const reads = async (want, what) => {
      for (let i = 0; i < 100 && bare() !== want; i++) await new Promise((r) => setTimeout(r, 100));
      assert.equal(bare(), want, `${what}:\n${pane()}`);
    };
    await reads(null, 'empty at the start');
    tmux('send-keys', '-t', 'box', '-l', 'owner is typing');
    await reads('owneristyping', 'typed text');
    tmux('send-keys', '-t', 'box', 'BSpace', 'BSpace', 'BSpace', 'Left');
    await reads('owneristyp', 'backspace; an arrow key is not text');
    tmux('send-keys', '-t', 'box', 'C-u');
    await reads(null, 'Ctrl-U');
    const long = 'word '.repeat(120);   // wraps over several rows of the 200 column pane
    tmux('send-keys', '-t', 'box', '-l', long);
    await reads(long.replace(/ /g, ''), 'wrapped text');
    tmux('send-keys', '-t', 'box', 'Enter');
    await reads(null, 'Enter');
    for (const keys of ['a short message', long, 'first line\nsecond line']) {
      const r = await fetch(`${d.url}/api/send/box`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ keys }) });
      const body = await r.text();
      assert.equal(r.status, 200, body);
      assert.doesNotMatch(body, /stuck|mixed|queued|unsent/, body);
      await reads(null, `sent: ${keys.slice(0, 20)}`);
    }
  } finally { d.stop(); }
});

const CLOSE = { connection: 'close' };
const until = async (ok, what, ms = 60_000) => {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) { last = await ok(); if (last) return last; }
  throw new Error(`timed out: ${what}`);
};

test('stand-in screens: a permission menu, a plan prompt and a confirm stop refuse an agent; a turn ends with the chosen question', { timeout: 150_000, skip: !hasTmux && 'no tmux' }, async () => {
  const question = 'which of the two layouts should I keep?';
  const d = await start({ model: false, env: { TICK_MS: '500', STALL_SETTLE_MS: '1000' }, screens: { menu: 'menu', plan: 'plan', confirm: 'confirm', ask: `ask ${question}` } });
  try {
    const get = async (p) => (await fetch(d.url + p, { headers: CLOSE })).json();
    const send = async (name, keys) => { const r = await fetch(`${d.url}/api/send/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', ...CLOSE }, body: JSON.stringify({ keys, by: 'manager-agent' }) }); return { status: r.status, text: await r.text() }; };
    const items = await until(async () => { const q = (await get('/api/voice/queue')).items; return q.length === 4 && q; }, 'four stops in the voice queue');
    const of = Object.fromEntries(items.map((x) => [x.session, x]));
    for (const n of ['menu', 'plan']) assert.equal(of[n].questionKind, 'menu', JSON.stringify(of[n]));
    assert.match(of.ask.question, /which of the two layouts should I keep/);
    assert.equal((await get('/api/sessions')).status.ask.stall.status, 'needs-owner');
    for (const [n, what] of [['menu', /at a permission prompt/], ['plan', /at a permission prompt/], ['confirm', /at a person-only confirm/]]) {
      const r = await send(n, 'yes');
      assert.equal(r.status, 409, `${n}: ${r.text}`);
      assert.match(r.text, what, n);
      assert.equal(d.typed(n), '', `${n}: nothing was typed`);
    }
    assert.equal((await send('ask', 'keep the first')).status, 200);
    await until(() => d.typed('ask') === 'keep the first\n', 'the answer is in the typed log');
    // changed while running: the same session turns to another screen
    d.show('ask', 'menu');
    await until(async () => (await send('ask', 'yes')).status === 409, 'the new screen is a permission menu');
    assert.throws(() => d.show('ask', 'popup'), /unknown screen/);
  } finally { d.stop(); }
});

test('doneCheckSec: the done check messages a session within seconds', { timeout: 100_000, skip: !hasTmux && 'no tmux' }, async () => {
  const d = await start({ model: false, idleHost: true, doneCheckSec: 3, env: { TICK_MS: '500', STALL_SETTLE_MS: '1000' }, screens: { box: 'end Shipped it.\n\nSTATUS: done — shipped' } });
  try {
    // the usual first run is after 4 minutes
    await until(() => /^Done check: /m.test(d.typed('box')), `a done check message; typed: ${d.typed('box')}`, 60_000);
  } finally { d.stop(); }
});
