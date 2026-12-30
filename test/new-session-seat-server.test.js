// Owner 2026-12-03: every new session starts on Claude Code. The REAL server.js is booted as a child process (temp state
// dir, temp HOME, private tmux socket, a fake `claude` that records what it was given): a MiniMax start launches Claude Code
// on the minimax:main seat, a seat that is not ready refuses with its reason, and `legacyAgent: true` keeps the old CLI.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { waitServer } from './helpers/wait-server.js';
import { dashboardHeaders } from './helpers/dashboard.js';
import { reapTmuxWhenGone } from './helpers/reap-tmux.js';
import { makeTmp } from '../scripts/tmp-mark.js';
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(makeTmp('seatstart-'));
const SOCK = `seatstart-${randomBytes(4).toString('hex')}`;
reapTmuxWhenGone(SOCK);
const REAL_TMUX = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';
const TMUX_WRAPPER = path.join(TMP, 'tmux-wrapper.sh');
fs.writeFileSync(TMUX_WRAPPER, `#!/bin/sh\nexec ${REAL_TMUX} -L ${SOCK} "$@"\n`, { mode: 0o755 });
const children = new Set();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (hasTmux) execFileSync(TMUX_WRAPPER, ['new-session', '-d', '-s', 'seat-fixture', '-x', '80', '-y', '20', 'sleep 3000']);

after(async () => {
  for (const c of children) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
  try { execFileSync(REAL_TMUX, ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* no server */ }
  fs.rmSync(path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, SOCK), { force: true });
  fs.rmSync(TMP, { recursive: true, force: true });
});

function freePort() {
  return new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
}

async function boot({ signedIn }) {
  const port = await freePort();
  const id = randomBytes(3).toString('hex');
  const state = path.join(TMP, `state-${id}`), home = path.join(TMP, `home-${id}`), out = path.join(TMP, `out-${id}`);
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(out, { recursive: true });
  const auth = path.join(home, '.minimax', 'auth', 'prod', 'en', 'mcode-public');
  fs.mkdirSync(auth, { recursive: true });
  if (signedIn) fs.writeFileSync(path.join(auth, 'auth-state.json'), JSON.stringify({ status: 'authenticated' }));
  fs.mkdirSync(path.join(home, '.config', 'anthropic'), { recursive: true });
  if (signedIn) fs.writeFileSync(path.join(home, '.config', 'anthropic', 'openrouter.key'), 'synthetic-or-key\n', { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'unified-sessions.json'), JSON.stringify({ enabled: true, seats: { 'minimax:main': { enabled: true }, 'openrouter:main': { enabled: true } } }));
  // Fake agents: each writes its seat marker and arguments to a file named after its first word, then waits.
  const fake = (who) => {
    const f = path.join(TMP, `fake-${who}-${id}.sh`);
    fs.writeFileSync(f, `#!/bin/sh\nprintf 'seat=%s account=%s args=%s\\n' "$GHOSTY_UNIFIED_SEAT" "$GHOSTY_CLAUDE_ACCOUNT" "$*" > ${out}/${who}.txt\nexec sleep 3000\n`, { mode: 0o755 });
    return f;
  };
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_SESSION_CAP: 'off', GHOSTY_STATE_DIR: state,
    TMUX_BIN: TMUX_WRAPPER, TLS_KEY: path.join(TMP, 'none.pem'), TLS_CERT: path.join(TMP, 'none.pem'),
    AGENT_CMD_CLAUDE: fake('claude'), AGENT_CMD_MINIMAX: fake('minimax'), AGENT_CMD_OPENROUTER: fake('openrouter') };
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  const api = async (method, p, body) => {
    const r = await fetch(`${base}${p}`, { method, headers: { ...dashboardHeaders(base), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  await waitServer(base, () => log, { child });
  const ran = async (who) => {
    const f = path.join(out, `${who}.txt`);
    for (let i = 0; i < 50 && !fs.existsSync(f); i++) await sleep(100);
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
  };
  return { api, base, home, state, ran, log: () => log };
}

test('a MiniMax start runs Claude Code on the minimax:main seat, tagged with the seat and carrying the prompt', { skip: !hasTmux && 'no tmux' }, async () => {
  const s = await boot({ signedIn: true });
  const r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'seat-mm', agent: 'minimax', model: 'MiniMax-M3', cwd: s.home, prompt: 'hello seat' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.agent, 'claude');
  assert.equal(r.body.seat, 'minimax:main');
  assert.equal(r.body.model, 'MiniMax-M3[1m]', 'the seat lists M3 with its 1M-window tag (unified-seats.js)');
  assert.equal(r.body.claudeAccount, undefined, 'a seat start takes no Claude account');
  const got = await s.ran('claude');
  assert.ok(got, `the fake claude never ran\n${s.log()}`);
  assert.match(got, /^seat=minimax:main account= /);
  assert.match(got, /--settings \S*unified-seat-mm\.settings\.json --model MiniMax-M3\[1m\] hello seat/);
  assert.equal(await s.ran('minimax'), null, 'the MiniMax CLI is not started');
  const settings = path.join(s.state, 'unified-seat-mm.settings.json');
  assert.equal(fs.statSync(settings).mode & 0o777, 0o600);
  assert.match(JSON.parse(fs.readFileSync(settings, 'utf8')).apiKeyHelper, /mcode-token\.js/);
});

test('a seat that is not ready refuses the start with its reason; legacyAgent keeps the MiniMax CLI', { skip: !hasTmux && 'no tmux' }, async () => {
  const s = await boot({ signedIn: false });
  const r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'seat-off', agent: 'minimax', cwd: s.home });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /minimax starts on Claude Code \(seat minimax:main\), and seat minimax:main is not ready/);
  assert.equal(await s.ran('claude'), null, 'nothing started');
  const legacy = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'seat-legacy', agent: 'minimax', cwd: s.home, legacyAgent: true });
  assert.equal(legacy.status, 200, JSON.stringify(legacy.body));
  assert.equal(legacy.body.agent, 'minimax');
  assert.equal(legacy.body.seat, undefined);
  assert.ok(await s.ran('minimax'), 'the MiniMax CLI runs');
});

test('an OpenRouter start runs Claude Code on the openrouter:main seat with the chosen model; no key file refuses it', { skip: !hasTmux && 'no tmux' }, async () => {
  const s = await boot({ signedIn: true });
  const r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'seat-or', agent: 'openrouter', model: 'deepseek/deepseek-v4.1-flash-1214', cwd: s.home, prompt: 'hello router' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.agent, 'claude');
  assert.equal(r.body.seat, 'openrouter:main');
  assert.equal(r.body.model, 'deepseek/deepseek-v4.1-flash-1214');
  const got = await s.ran('claude');
  assert.ok(got, `the fake claude never ran\n${s.log()}`);
  assert.match(got, /^seat=openrouter:main account= /);
  assert.match(got, /--model deepseek\/deepseek-v4\.1-flash-1214 hello router/);
  assert.equal(await s.ran('openrouter'), null, 'the OpenRouter CLI is not started');
  const off = await boot({ signedIn: false });
  const no = await off.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'seat-or-off', agent: 'openrouter', cwd: off.home });
  assert.equal(no.status, 409);
  assert.match(no.body.error, /openrouter starts on Claude Code \(seat openrouter:main\), and seat openrouter:main is not ready/);
});

test('the harness tick: harness:false starts the light Claude Code and marks the session; another CLI refuses it', { skip: !hasTmux && 'no tmux' }, async () => {
  const s = await boot({ signedIn: false });
  const r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'bare-cc', agent: 'claude', cwd: s.home, prompt: 'no harness', harness: false });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.harness, false);
  const got = await s.ran('claude');
  assert.ok(got, `the fake claude never ran\n${s.log()}`);
  assert.match(got, /--safe-mode --tools Bash --system-prompt-file \S*bare-mode\.md/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.state, 'sessions.json'), 'utf8'))['bare-cc'].noHarness, true);
  const legacy = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'bare-mm', agent: 'minimax', cwd: s.home, legacyAgent: true, harness: false });
  assert.equal(legacy.status, 400);
  assert.match(legacy.body.error, /Claude Code only/);
  const bad = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'bare-bad', agent: 'claude', cwd: s.home, harness: 'no' });
  assert.equal(bad.status, 400);
});

test('the harness tick on a seat: an OpenRouter start without the harness is the light Claude Code on its seat', { skip: !hasTmux && 'no tmux' }, async () => {
  const s = await boot({ signedIn: true });
  const r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'bare-or', agent: 'openrouter', model: 'deepseek/deepseek-v4.1-flash-1214', cwd: s.home, prompt: 'no harness', harness: false });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.seat, 'openrouter:main');
  assert.equal(r.body.harness, false);
  const got = await s.ran('claude');
  assert.ok(got, `the fake claude never ran\n${s.log()}`);
  assert.match(got, /^seat=openrouter:main /);
  assert.match(got, /--safe-mode --tools Bash --system-prompt-file \S*bare-mode\.md/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.state, 'sessions.json'), 'utf8'))['bare-or'].noHarness, true);
});

test('a default start keeps the harness: no --safe-mode, no mark', { skip: !hasTmux && 'no tmux' }, async () => {
  const s = await boot({ signedIn: false });
  const r = await s.api('POST', '/api/sessions', { local: true, localReason: 'test', name: 'with-cc', agent: 'claude', cwd: s.home });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.harness, undefined);
  const got = await s.ran('claude');
  assert.ok(got);
  assert.doesNotMatch(got, /--safe-mode|--system-prompt-file/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.state, 'sessions.json'), 'utf8'))['with-cc'].noHarness, undefined);
});

test('an API start without a browser behind it goes to the cloud; a local one needs a reason', { skip: !hasTmux && 'no tmux' }, async () => {
  const s = await boot({ signedIn: true });
  const bot = async (body) => {
    const r = await fetch(`${s.base}/api/sessions`, { method: 'POST', headers: { 'user-agent': 'curl/8.5.0', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  let r = await bot({ name: 'bot-cloud', agent: 'claude', cwd: s.home });
  assert.equal(r.status, 400, JSON.stringify(r.body)); assert.match(r.body.error, /goes to the cloud/);
  r = await bot({ name: 'bot-local', agent: 'claude', cwd: s.home, local: true });
  assert.equal(r.status, 400); assert.match(r.body.error, /needs a reason/);
});
