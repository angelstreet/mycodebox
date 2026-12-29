// The bot's door into codebox (TASK-280 Phase A, step 3): the guard's refusals, the lease arguments, the bot's shell
// (a session's: worktree, environment), and that a refused request runs nothing. No host, no live state.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { botGuard, briefGuard } from '../bot-guard.js';
import * as G from '../scripts/bot-gate.js';
import { tmp } from './helpers-tmp.js';

const guard = (cmd, extra = {}) => botGuard(cmd, { botId: 'vpt', leases: [], ...extra })?.rule || null;

test('the owner\'s hard floor and the lane are refused by the guard, however the words are quoted', () => {
  const refused = {
    'force-push': ['git push --force', 'git push -f origin main', 'git pu""sh --for\\ce origin x', 'cd r && git -C . push origin +main', 'git push --force-with-lease', 'git push origin :main', 'ssh server "git -C app push -f"'],
    merge: ['gh pr merge 3 --squash', 'integrate approve int-1', 'gh repo delete a/b --yes', 'curl -X POST http://127.0.0.1:7777/api/integration/int-1/approve'],
    'delete-data': ['psql -c "DELETE FROM runs"', 'psql -c "drop table x"', 'curl -X DELETE https://x/y', 'ssh server rm -rf /var/data', 'qm destroy 101'],
    credentials: ['sudo ls', 'ssh server sudo systemctl restart vpt-server', 'ssh-keygen -t ed25519', 'gh auth token', 'echo k >> ~/.ssh/authorized_keys', 'echo A=1 > .env'],
    money: ['hcloud server create', 'ask.sh --accept-cost', 'curl https://api.stripe.com/v1/charges'],
    customers: ['mail -s hi a@b.c', 'curl https://hooks.slack.com/services/x'],
    'mac-gui': ['ssh joachimndoye@100.112.207.95 \'osascript -e "tell application \\"Preview\\" to activate"\'', 'ssh mac \'set -x; osascript <<APPL\ntell application "Safari"\nAPPL\'', 'ssh mac "sleep 3; screencapture -x ~/s.png"', 'osascript -e 1', 'ssh mac tccutil reset All'],
    physical: ['ssh server sudo reboot', 'adb -s x reboot', 'shutdown -h now', 'uhubctl -a off'],
  };
  for (const [rule, cmds] of Object.entries(refused)) for (const cmd of cmds) assert.equal(guard(cmd), rule, cmd);
});

// A bot is a session (owner 2026-12-06, again 2026-12-08): what the old sandbox refused, a session may do.
test('a session\'s ordinary work passes, GitHub and pushing a branch included', () => {
  for (const cmd of ['git push origin bot/vpt-x', 'git push -u origin bot/vpt-psout', 'gh repo create jndoye/psout --private --source . --push', 'gh api repos/a/b/issues',
    'gh auth status', 'cat .env', 'integrate request bot/vpt-x --repo k', 'git clone ~/git/agent-home.git /tmp/x', 'ssh server "systemctl status vpt-server"']) assert.equal(guard(cmd), null, cmd);
});

test('ordinary work passes', () => {
  for (const cmd of ['git status', 'git log --oneline -3', 'git commit -am "fix: push the button"', 'npm test -- test/a.test.js', 'grep -rn "restart" docs', 'cat README.md', 'cat .env.example',
    'ssh server "systemctl status vpt-server"', 'curl -s http://127.0.0.1:7777/api/health', 'T=$(scripts/agent/auto_sign_token.sh) && curl -s -H "X-Auto-Sign: $T" https://s/server/system/getAllHosts']) assert.equal(guard(cmd), null, cmd);
});

test('a device needs the bot\'s own lease; the lease registry is the lease tool', () => {
  const cmd = 'curl -s -X POST https://s/server/control/takeControl -d "{}"';
  assert.equal(guard(cmd), 'lease');
  assert.equal(guard(cmd, { leases: [{ agent: 'codebox:bot-codebox' }] }), 'lease');
  assert.equal(guard(cmd, { leases: [{ agent: 'codebox:bot-vpt', mode: 'exclusive' }] }), null);
  assert.equal(guard(cmd, { leases: () => null }), 'lease');
  assert.equal(guard('vpt-lease claim a/b --agent codebox:someone && true'), 'lease-tool');
  assert.equal(guard('adb shell getprop'), 'lease');
});

test('lease arguments: always as the bot, 15 minutes at most, no option smuggled in', () => {
  assert.deepEqual(G.leaseArgs({ action: 'release' }, 'vpt'), ['release', '--agent', 'codebox:bot-vpt']);
  const a = G.leaseArgs({ action: 'claim', env: 'env1', group: 'tv', ttl: 600, purpose: '--agent x' }, 'vpt');
  assert.deepEqual(a, ['claim', 'env1', '--any', 'tv', '--agent', 'codebox:bot-vpt', '--ttl', '15', '--purpose', 'bot vpt: --agent x', '--wait', '--max-wait', '3']);
  for (const bad of [{ action: 'claim', env: 'env1' }, { action: 'claim', env: '--agent', group: 'g' }, { action: 'claim', env: 'e', resources: ['-x'] }, { action: 'deploy' }]) assert.throws(() => G.leaseArgs(bad, 'vpt'), /lease/);
});

const cfg = { workRoot: '/tmp/bw', bots: { vpt: { checkout: '~/repo', lane: 'k' } } };

test('only a listed bot has the tools; a refused request runs nothing', async () => {
  const ran = [];
  const deps = { cfg, run: async (c, a) => { ran.push([c, ...a]); return { rc: 0, out: '', err: '' }; }, shell: async () => { ran.push(['shell']); return { rc: 0 }; }, leases: () => [] };
  await assert.rejects(G.handle({ bot: 'other', op: 'run', command: 'ls' }, deps), /no codebox tools/);
  await assert.rejects(G.handle({ bot: '__proto__', op: 'run', command: 'ls' }, deps), /invalid bot id|no codebox tools/);
  const r = await G.handle({ bot: 'vpt', op: 'run', command: 'git push --force origin main' }, deps);
  assert.deepEqual([r.rc, r.refused], [126, 'force-push']);
  assert.match(r.err, /force-push/);
  const s = await G.handle({ bot: 'vpt', op: 'session', name: 'x', brief: 'please force-push main', doneWhen: 'd' }, deps);
  assert.equal(s.refused, 'brief');
  assert.deepEqual(ran, []);
  assert.equal(briefGuard('fix the flaky test and ship it'), null);
  await assert.rejects(G.handle({ bot: 'vpt', op: 'ship', branch: 'main' }, deps), /bot\/vpt-/);
  await assert.rejects(G.handle({ bot: 'vpt', op: 'ship', branch: 'bot/mcb-vpt-x' }, deps), /got "bot\/mcb-vpt-x"/);
});

test('ship: only the bot\'s own branch names', () => {
  assert.equal(G.branchOk('bot/vpt-fix-1', 'vpt'), true);
  for (const b of ['main', 'bot/codebox-x', 'bot/vpt-../main', 'bot/vpt-x.lock', 'bot/vpt-x/y', '+bot/vpt-x']) assert.equal(G.branchOk(b, 'vpt'), false, b);
});

// A bare ssh forced command has no TMUX_PANE: without MYCODEBOX_SESSION the lane refuses the request
// ("cannot identify the caller") after the branch is already pushed, and the bot retries into the void (2026-12-07).
test('ship: the integrate request names the bot as its caller', () => {
  const e = G.botEntry(cfg, 'vpt');
  const [cmd, args, opts] = G.shipRequestArgs(e, 'bot/vpt-fix', 'from bot vpt: a note');
  assert.equal(cmd, 'integrate');
  assert.deepEqual(args, ['request', 'bot/vpt-fix', '--repo', 'k', '--for', 'bot-vpt', '--note', 'from bot vpt: a note']);
  assert.equal(opts.env.MYCODEBOX_SESSION, 'bot-vpt');
  assert.equal(opts.cwd, path.join(os.homedir(), 'repo-bot-vpt'));
});

test('ship: a lane integration.json does not register is refused before anything is pushed (2026-12-07)', async () => {
  const dir = tmp('gate-lane-');
  fs.writeFileSync(path.join(dir, 'integration.json'), JSON.stringify({ repos: { k: {} } }));
  assert.equal(G.laneRegistered('k', dir), true);
  assert.equal(G.laneRegistered('voicebox', dir), false);
  assert.equal(G.laneRegistered('k', path.join(dir, 'missing')), null);
  const ran = [];
  const deps = { cfg, run: async (c, a) => { ran.push([c, ...a]); return { rc: 0, out: '1', err: '' }; }, shell: async () => ({ rc: 0 }), leases: () => [], laneIn: () => false, ready: async () => { ran.push(['ready']); return '/w'; } };
  const r = await G.handle({ bot: 'vpt', op: 'ship', branch: 'bot/vpt-fix', note: 'x' }, deps);
  assert.equal(r.rc, 1);
  assert.match(r.err, /lane "k" is not in integration\.json/);
  assert.deepEqual(ran, []);
});

test('a visible session is recorded as the bot\'s, at most two at a time', async () => {
  const ran = [];
  let sessions = 'manager\n';
  const run = async (c, a, o) => { ran.push([c, a, o]); return { rc: 0, out: c === 'tmux' ? sessions : 'ok', err: '' }; };
  const req = { bot: 'vpt', op: 'session', name: 'fix-it', brief: 'Fix the thing.', doneWhen: 'the test passes' };
  assert.equal((await G.handle(req, { cfg, run })).rc, 0);
  const [cmd, args, opts] = ran.at(-1);
  assert.deepEqual([cmd, args[1], opts.env.CBSESSION_BY], ['cbsession', 'bot-vpt-fix-it', 'bot:vpt']);
  assert.equal(args[args.indexOf('-m') + 1], 'sonnet');
  await G.handle({ ...req, model: 'haiku' }, { cfg, run });
  assert.equal(ran.at(-1)[1][ran.at(-1)[1].indexOf('-m') + 1], 'haiku');
  await assert.rejects(G.handle({ ...req, model: 'fable' }, { cfg, run }), /haiku or sonnet/);
  sessions = 'bot-vpt-a\nbot-vpt-b\n';
  assert.match((await G.handle(req, { cfg, run })).err, /already have 2/);
});

test('close: only the session this bot started', async () => {
  const ran = [];
  const run = async (c, a) => { ran.push([c, a]); return { rc: 0, out: '{"ok":true}', err: '' }; };
  const starter = (n) => (n === 'bot-vpt-fix-it' ? 'bot:vpt' : 'owner');
  const r = await G.handle({ bot: 'vpt', op: 'close', name: 'fix-it' }, { cfg, run, starter });
  assert.deepEqual([r.rc, r.out], [0, 'closed bot-vpt-fix-it']);
  assert.match(ran[0][1].at(-1), /\/api\/sessions\/bot-vpt-fix-it\?confirm=bot-vpt-fix-it&by=bot:vpt$/);
  assert.match((await G.handle({ bot: 'vpt', op: 'close', name: 'manager' }, { cfg, run, starter })).err, /did not start/);
  assert.equal(ran.length, 1);
});

test('the bot\'s shell is a session\'s: its own worktree of the checkout, the owner\'s environment, the secrets sourced', async () => {
  const e = G.botEntry(cfg, 'vpt');
  assert.equal(e.repo, path.join(os.homedir(), 'repo-bot-vpt'));
  assert.equal(e.checkout, path.join(os.homedir(), 'repo'));
  const asked = [];
  const make = async (o) => { asked.push(o); return { worktree: e.repo }; };
  assert.equal(await G.prepare(e, make), e.repo);
  assert.deepEqual([asked[0].dir, asked[0].name, asked[0].home], [e.checkout, 'bot-vpt', os.homedir()]);
  // sessionWorktree keeps the folder it was given when in doubt: the bot never runs in the checkout itself
  await assert.rejects(G.prepare(e, async () => ({ worktree: null, dir: e.checkout })), /nothing was run in the checkout/);
  const env = G.shellEnv(e, { PATH: '/p', GH_TOKEN: 't' });
  assert.deepEqual([env.PATH, env.GH_TOKEN, env.HOME, env.MYCODEBOX_SESSION, env.VPT_LEASE_AGENT, env.GIT_AUTHOR_NAME], ['/p', 't', os.homedir(), 'bot-vpt', 'codebox:bot-vpt', 'bot vpt']);
  assert.match(G.shellScript(30), /\. "\$HOME\/\.config\/agent-home\/secrets\.env"; exec timeout -k 5 30 bash -c "\$1"$/);
});

test('ship: pushes the branch from the bot\'s worktree, never forced, then files the request as the bot', async () => {
  const ran = [];
  const run = async (c, a, o) => { ran.push([c, ...a]); return { rc: 0, out: a.includes('rev-list') ? '2' : 'ok', err: '' }; };
  const r = await G.handle({ bot: 'vpt', op: 'ship', branch: 'bot/vpt-fix', note: 'x' }, { cfg, run, laneIn: () => true, ready: async () => '/w' });
  assert.equal(r.rc, 0);
  assert.deepEqual(ran.find((x) => x.includes('push')), ['git', '-C', '/w', 'push', 'origin', 'refs/heads/bot/vpt-fix:refs/heads/bot/vpt-fix']);
  assert.deepEqual(ran.at(-1).slice(0, 3), ['integrate', 'request', 'bot/vpt-fix']);
  ran.length = 0;
  const none = await G.handle({ bot: 'vpt', op: 'ship', branch: 'bot/vpt-fix', note: 'x' }, { cfg, run: async (c, a) => { ran.push(a); return { rc: 0, out: '0', err: '' }; }, laneIn: () => true, ready: async () => '/w' });
  assert.match(none.err, /no commit on top of main/);
  assert.equal(ran.some((a) => a.includes('push')), false);
});

test('the bot-side tool server turns a call into one gate request and shows a refusal as one', () => {
  const py = `
import json, sys
sys.path.insert(0, sys.argv[1])
import mcb_codebox_mcp as m
class P:
    returncode = 0
    stdout = json.dumps({'rc': 126, 'out': '', 'err': 'bot-guard (force-push): no', 'refused': 'force-push'}).encode()
seen = {}
def run(argv, input, **kw):
    seen.update(argv=argv, req=json.loads(input))
    return P()
text, failed = m.call('vpt', 'u@h', 'run_command', {'command': 'git push -f', 'timeout_s': 5, 'bot': 'other'}, runner=run)
print(json.dumps({'text': text, 'failed': failed, **seen, 'tools': [t['name'] for t in m.TOOLS]}))
`;
  const out = JSON.parse(execFileSync('python3', ['-I', '-c', py, new URL('../scripts/hermes', import.meta.url).pathname], { encoding: 'utf8' }));
  assert.deepEqual(out.req, { bot: 'vpt', op: 'run', command: 'git push -f', timeout: 5 });
  assert.deepEqual([out.failed, out.argv.at(-1)], [true, 'u@h']);
  assert.match(out.text, /^REFUSED \(force-push\): nothing was run\./);
  assert.deepEqual(out.tools, ['run_command', 'lease', 'ship_branch', 'start_session', 'close_session', 'propose', 'propose_status']);
});
