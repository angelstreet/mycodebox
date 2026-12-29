// A seat move must WAIT for the new agent to attach to the target account. The agent needs a moment to boot and to write
// its session file: a wait that spins without a delay gives up before it appears. That is the live failure of 2026-12-04
// (the move was reported as failed while the session already ran on the target account).
// The stand-in for the Claude Code CLI takes three seconds to boot when it resumes a conversation, so the move can only
// commit if it really waits.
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(makeTmp('unifiedverify-'));
const SOCK = `unifiedverify-${randomBytes(4).toString('hex')}`;
reapTmuxWhenGone(SOCK);
const REAL_TMUX = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';
const TMUX_WRAPPER = path.join(TMP, 'tmux-wrapper.sh');
fs.writeFileSync(TMUX_WRAPPER, `#!/bin/sh\nexec ${REAL_TMUX} -L ${SOCK} "$@"\n`, { mode: 0o755 });
const children = new Set();

const SESSION = 'move-fixture';
const CONVERSATION = 'fixture-conversation-1';
const TARGET_ACCOUNT = 'team1';          // claude:seat-b
const BIN = path.join(TMP, 'bin');
const SESSIONS = path.join(TMP, 'sessions');
const HOME_DIR = path.join(TMP, 'home');
const WORK = path.join(HOME_DIR, 'work');        // the session folder lives under $HOME (the server refuses a folder outside it)
for (const d of [BIN, SESSIONS, HOME_DIR, WORK]) fs.mkdirSync(d, { recursive: true });

// The stand-in for the Claude Code CLI: it writes the session file the dashboard reads, exits on /exit (the park types it),
// and a resumed agent draws its prompt box after three seconds of boot (the delay the real agent needs before the dashboard can see it).
const FAKE_CLAUDE = path.join(BIN, 'claude');
fs.writeFileSync(FAKE_CLAUDE, `#!/bin/sh
case "$*" in
  *--resume*) sleep 3; printf '────────────────────────────────────────\\n❯ \\n────────────────────────────────────────\\n' ;;
esac
printf '{"sessionId":"${CONVERSATION}","pid":%s,"cwd":"${WORK}","name":"${SESSION}","status":"idle","statusUpdatedAt":%s}\\n' "$$" "$(date +%s)000" > '${SESSIONS}/'"$$"'.json'
while IFS= read -r line; do
  case "$line" in /exit|exit) exit 0 ;; esac
done
`, { mode: 0o755 });

// The lease registry the park reads: an empty one, so the fixture session holds no lease.
const FAKE_LEASE = path.join(BIN, 'vpt-lease');
fs.writeFileSync(FAKE_LEASE, `#!/bin/sh
case "$1" in
  list) printf '{"leases":[],"waiters":[],"tickets":[]}' ;;
  *) printf '{}' ;;
esac
`, { mode: 0o755 });

// The test's tmux server starts from a clean environment: the seat marker of the session that runs this test would
// otherwise reach every pane of this server and label the fixture as a gateway seat.
execFileSync(TMUX_WRAPPER, ['new-session', '-d', '-s', SESSION, '-x', '80', '-y', '20', `${FAKE_CLAUDE} --dangerously-skip-permissions -n ${SESSION}`],
  { env: { PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: TMP } });

after(async () => {
  for (const c of children) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
  try { execFileSync(REAL_TMUX, ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* no server */ }
  fs.rmSync(path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, SOCK), { force: true });
  fs.rmSync(TMP, { recursive: true, force: true });
});

function freePort() {
  return new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
}

// The account of the live agent of the fixture session: the session file of the running process.
function liveAccount() {
  for (const f of fs.readdirSync(SESSIONS).filter((x) => /^\d+\.json$/.test(x))) {
    const info = JSON.parse(fs.readFileSync(path.join(SESSIONS, f), 'utf8'));
    let env = '';
    try { env = fs.readFileSync(`/proc/${info.pid}/environ`, 'utf8'); } catch { continue; }   // the process is gone
    const m = /GHOSTY_CLAUDE_ACCOUNT=([^\0]+)/.exec(env);
    return { pid: info.pid, account: m ? m[1] : 'default' };
  }
  return null;
}

async function boot() {
  const port = await freePort();
  const state = path.join(TMP, `state-${randomBytes(3).toString('hex')}`);
  const home = HOME_DIR;
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), '{}');
  fs.writeFileSync(path.join(state, 'manager.json'), JSON.stringify({ enabled: true, aiTriage: 'off', suggestionTriage: 'off', ownerStopTriage: 'off', routerShadow: false, wakeShadow: false }));
  // A logged-in team1 account, so claude:seat-b is a selectable native seat.
  const team1 = path.join(home, '.claude-accounts', 'team1');
  fs.mkdirSync(team1, { recursive: true });
  fs.writeFileSync(path.join(team1, '.credentials.json'), '{}');
  fs.writeFileSync(path.join(state, 'claude-accounts.json'), JSON.stringify({ accounts: [{ id: 'default', label: 'Default' }, { id: TARGET_ACCOUNT, label: 'Team one', configDir: team1 }], reserveForOwner: [TARGET_ACCOUNT] }));
  fs.writeFileSync(path.join(state, 'unified-sessions.json'), JSON.stringify({ enabled: true, seats: { 'claude:seat-a': { enabled: true }, 'claude:seat-b': { enabled: true } } }));
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: process.env.TMUX_TMPDIR || '/tmp', HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state,
    TMUX_BIN: TMUX_WRAPPER, TLS_KEY: path.join(TMP, 'none.pem'), TLS_CERT: path.join(TMP, 'none.pem'), GHOSTY_NO_UI_REVIEW_NIGHTLY: '1', TICK_MS: '500',
    CLAUDE_SESSIONS_DIR: SESSIONS, GHOSTY_OWNER_LOCAL: 'allow', AGENT_CMD_CLAUDE: `${FAKE_CLAUDE} --dangerously-skip-permissions`, DEPLOY_REGISTRY: JSON.stringify([FAKE_LEASE]) };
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
  return { api, state, log: () => log };
}

// The target is reserved for the owner and the session was not started by the owner: the owner's click is what allows it (2026-12-30).
test('a move waits for the new agent: a late agent still commits on the target account', async () => {
  const s = await boot();
  const opts = await s.api('GET', `/api/sessions/${SESSION}/move-options`);
  assert.equal(opts.status, 200, `move-options: ${JSON.stringify(opts.body)}`);
  assert.equal(opts.body.currentSeat, 'claude:seat-a', 'the fixture runs on the default account (seat-a)');

  const t0 = Date.now();
  const m = await s.api('POST', `/api/sessions/${SESSION}/move`, { to: 'claude:seat-b', expectedRevision: opts.body.revision, idempotencyKey: 'verify-1' });
  const waited = Date.now() - t0;
  assert.equal(m.status, 200, `the move answers 200: ${JSON.stringify(m.body)}`);
  assert.equal(m.body.state, 'committed', `the move commits once the agent is attached: ${JSON.stringify(m.body)}`);
  assert.ok(waited > 2500, `the move waited for the agent to boot (${waited} ms)`);

  const view = await s.api('GET', `/api/sessions/${SESSION}/move`);
  assert.equal(view.body.move.state, 'committed');
  assert.equal(view.body.move.verified.account, TARGET_ACCOUNT, 'the verified identity is the target account');
  const live = liveAccount();
  assert.equal(live?.account, TARGET_ACCOUNT, 'the agent runs on the target account');
});
