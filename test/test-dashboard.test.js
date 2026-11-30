// The throwaway dashboard for testers: picks a real login, and leaves nothing behind, also after being killed outright.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { loginOf, reap, parseArgs, checkSeed, start, PREFIX } from '../scripts/test-dashboard.js';
import { typedDraft } from '../send-journal.js';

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
});

test('reap removes only the dirs of dead runs', () => {
  const root = mkdtempSync(join(tmpdir(), 'testdash-reap-'));
  const mk = (n, pid) => { const d = join(root, PREFIX + n); mkdirSync(d); writeFileSync(join(d, 'owner.json'), JSON.stringify({ pid, serverPid: null })); return d; };
  const dead = mk('dead', 2 ** 22 + 5), live = mk('live', process.pid);
  assert.deepEqual(reap(root), [dead]);
  assert.equal(existsSync(live), true);
  rmSync(root, { recursive: true, force: true });
});

test('running it: SIGTERM removes the server, the tmux server and the files', async () => {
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

test('with a command: it gets the dashboard, its exit code comes back and nothing else is printed after it', () => {
  const r = spawnSync(process.execPath, ['scripts/test-dashboard.js', '--no-model', '--', 'sh', '-c', 'curl -sf "$TEST_DASHBOARD_URL/api/health" >/dev/null && echo "$TEST_DASHBOARD_STATE"; exit 3'], { encoding: 'utf8', timeout: 90000 });
  assert.equal(r.status, 3, r.stderr);
  assert.doesNotMatch(r.stderr, /test server stopped|Error/);
  assert.equal(existsSync(dirname(r.stdout.trim())), false);
});

test('a seed is loaded before the server starts, and its manager.json turns on only what it names', async () => {
  const seed = mkdtempSync(join(tmpdir(), 'testdash-seed-'));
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
  const root = mkdtempSync(join(tmpdir(), 'testdash-bad-')), live = join(root, 'state', 'ghosty'), ok = join(root, 'ok');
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

test('--idle-host is passed to the test server, and only when asked', async () => {
  for (const idleHost of [false, true]) {
    const d = await start({ model: false, idleHost });
    try { assert.equal(readFileSync(`/proc/${d.server.pid}/environ`, 'utf8').split('\0').includes('GHOSTY_TEST_IDLE_HOST=1'), idleHost); }
    finally { d.stop(); }
  }
});

test('the stand-in shows typed text inside its input box, where the draft checks read it, and a sent message leaves it empty', async () => {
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
