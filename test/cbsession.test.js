import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'cbsession');
const home = tmp('cbs-');
const work = path.join(home, 'work'); fs.mkdirSync(work);
fs.writeFileSync(path.join(home, 'handover.md'), '# h\nGoal: do it.\nDone when:\n1. the check passes with a run id\n');
const runEnv = (extra, ...args) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', env: { CBSESSION_LEGACY_PROVIDER: '1', CBSESSION_BY: 'owner', PATH: process.env.PATH, HOME: home, MCODE_NODE_DIR: '/opt/fake-node/bin', GHOSTY_STATE_DIR: path.join(home, 'state'), ...extra } });
const run = (...args) => runEnv({}, ...args);
const API_OK = { CBSESSION_API_INTERACTIVE: '1' };   // -b NAME is refused without it (interactive Claude Code on an API key)
const launch = (name) => fs.readFileSync(path.join(home, 'handovers', `${name}.launch.sh`), 'utf8');

test('dry run per provider writes the launch file and starts nothing', () => {
  let r = run('-x', '-n', 'cb-claude', '-d', work, '-m', 'haiku', '-t', 'do it');
  assert.equal(r.status, 0, r.stderr);
  const c = launch('cb-claude');
  assert.match(c, /--dangerously-skip-permissions --remote-control cb-claude -n cb-claude --model haiku/);
  assert.match(c, /\[ -r "\$HOME\/\.config\/agent-home\/secrets\.env" \] && \. "\$HOME\/\.config\/agent-home\/secrets\.env"/,
    'the agent-home secrets are sourced, so the MCP header reference resolves');
  assert.match(c, new RegExp(`cd ${work}`));
  const pr = fs.readFileSync(path.join(home, 'handovers', 'cb-claude.prompt.md'), 'utf8');
  assert.match(pr, /^Ship rule \(owner 2026-11-11/, 'the ship rule comes first');
  assert.match(pr, /\n\ndo it\n/, 'then the text');
  assert.match(pr, /found-bug --title/, 'then the found-bugs rule footer');
  r = run('-x', '-n', 'cb-codex', '-d', work, '-p', 'codex', '-m', 'gpt-x', '-t', 'x');
  assert.match(launch('cb-codex'), /codex --dangerously-bypass-approvals-and-sandbox -m gpt-x/);
  r = run('-x', '-n', 'cb-mm', '-d', work, '-p', 'minimax', '-t', 'x');
  assert.match(launch('cb-mm'), /export PATH=\/opt\/fake-node\/bin:\S+\/\.local\/bin:\$PATH\n/);
  assert.match(launch('cb-mm'), /command -v mcode >\/dev\/null \|\| \{ echo .*exit 127; \}\nmcode -m minimax\/MiniMax-M3 /);
  r = run('-x', '-n', 'cb-oc', '-d', work, '-p', 'opencode', '-m', 'p/m', '-t', 'x');
  assert.match(launch('cb-oc'), /opencode -m p\/m --prompt/);
  // the shell session runs on the Go plan too, with the owner's own model choice (no whitelist)
  assert.match(launch('cb-oc'), /OPENCODE_CONFIG_CONTENT='\{"\$schema".*"enabled_providers":\["opencode-go","opencode"\].*"permission":"allow"\}'/);
  assert.doesNotMatch(launch('cb-oc'), /whitelist/, 'the shell session picks its own model');
  r = run('-x', '-n', 'cb-h', '-d', work, '-H', path.join(home, 'handover.md'));
  assert.match(fs.readFileSync(path.join(home, 'handovers', 'cb-h.prompt.md'), 'utf8'), /Read the handover: .*handover\.md/);
});

test('batch start: -B runs one prompt headless (mcode exec) so the session ends by itself', () => {
  let r = run('-x', '-n', 'cb-mm-batch', '-d', work, '-p', 'minimax', '-B', '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  const c = launch('cb-mm-batch');
  assert.match(c, /mcode exec --cwd .* --permission full --output-format text --model minimax\/MiniMax-M3 -o .*cb-mm-batch\.final\.md/);
  assert.doesNotMatch(c, /\nmcode -m /, 'the interactive launch is not used in batch mode');
  // without -B the interactive launch is unchanged
  r = run('-x', '-n', 'cb-mm', '-d', work, '-p', 'minimax', '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.match(launch('cb-mm'), /mcode -m minimax\/MiniMax-M3 /);
  // -B is refused where there is no headless mode
  r = run('-x', '-n', 'cb-claude-batch', '-d', work, '-p', 'claude', '-B', '-t', 'x');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /only supported for -p minimax/);
});

test('billing: sub drops env keys, -b NAME points apiKeyHelper at the key file', () => {
  let r = run('-x', '-n', 'cb-sub', '-d', work, '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.match(launch('cb-sub'), /env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN (?:CLAUDE_CODE_SUBAGENT_MODEL=sonnet )?\S+\/claude --dangerously/);
  const kd = path.join(home, '.config', 'anthropic'); fs.mkdirSync(kd, { recursive: true });
  fs.writeFileSync(path.join(kd, 'team.key'), 'sk-ant-secret\n', { mode: 0o600 });
  fs.writeFileSync(path.join(kd, 'team.workspace'), 'wrkspc_abc\n');
  r = run('-x', '-n', 'cb-refused', '-d', work, '-b', 'team', '-t', 'x');
  assert.equal(r.status, 2, 'an interactive session on an API key is refused');
  assert.match(r.stderr, /refused: -b team would start an INTERACTIVE Claude Code session on an API key/);
  assert.match(r.stderr, /claude -p/);
  assert.ok(!fs.existsSync(path.join(home, 'handovers', 'cb-refused.launch.sh')), 'nothing written for a refused start');
  r = runEnv(API_OK, '-x', '-n', 'cb-team', '-d', work, '-b', 'team', '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  const sj = path.join(home, 'handovers', 'cb-team.settings.json');
  assert.match(launch('cb-team'), new RegExp(`claude --settings ${sj} --dangerously`));
  const st = JSON.parse(fs.readFileSync(sj, 'utf8'));
  assert.equal(st.apiKeyHelper, `cat "${path.join(kd, 'team.key')}"`);
  assert.equal(st.env.ANTHROPIC_CUSTOM_HEADERS, 'anthropic-workspace-id: wrkspc_abc');
  assert.ok(!launch('cb-team').includes('sk-ant-secret') && !fs.readFileSync(sj, 'utf8').includes('sk-ant-secret'));
  assert.equal(runEnv(API_OK, '-x', '-n', 'cb-nokey', '-d', work, '-b', 'missing', '-t', 'x').status, 2);
  assert.equal(runEnv(API_OK, '-x', '-n', 'cb-mmb', '-d', work, '-p', 'minimax', '-b', 'team', '-t', 'x').status, 2);
});

test('argument errors', () => {
  assert.equal(run('-x', '-n', 'bad name', '-d', work, '-t', 'x').status, 2);
  assert.equal(run('-x', '-n', 'ok', '-d', '/nonexistent-dir', '-t', 'x').status, 2);
  assert.equal(run('-x', '-n', 'ok', '-d', work, '-p', 'nope', '-t', 'x').status, 2);
  assert.equal(run('-x', '-n', 'ok', '-d', work).status, 2);
});

test('the script has no host name or hard-coded node dir without the override', () => {
  const s = fs.readFileSync(SCRIPT, 'utf8');
  assert.ok(!/(?<!my)codebox/i.test(s));
  assert.match(s, /\$\{MCODE_NODE_DIR:-/);
  assert.ok(!/node-v24\.\d+\.\d+/.test(s), 'no node version is hardcoded');
});

test('minimax: the newest ~/.local/node-v24* wins, MCODE_NODE_DIR overrides, a missing mcode fails loudly', () => {
  for (const v of ['v24.9.0', 'v24.22.1', 'v24.21.0']) fs.mkdirSync(path.join(home, '.local', `node-${v}-linux-x64`, 'bin'), { recursive: true });
  const env = { CBSESSION_LEGACY_PROVIDER: '1', CBSESSION_BY: 'owner', PATH: process.env.PATH, HOME: home, GHOSTY_STATE_DIR: path.join(home, 'state') };
  let r = spawnSync('bash', [SCRIPT, '-x', '-n', 'cb-mm2', '-d', work, '-p', 'minimax', '-t', 'x'], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assert.match(launch('cb-mm2'), /node-v24\.22\.1-linux-x64\/bin:\S+\/\.local\/bin:\$PATH/);
  assert.ok(!launch('cb-mm2').includes('v24.21.0'));
  // a real start with no mcode anywhere refuses before it creates a tmux session
  r = spawnSync('bash', [SCRIPT, '-n', 'cb-mm3', '-d', work, '-p', 'minimax', '-t', 'x'], { encoding: 'utf8', env: { ...env, PATH: '/usr/bin:/bin' } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /mcode not found/);
  // the launch file itself fails loudly when run without mcode
  const out = spawnSync('bash', [path.join(home, 'handovers', 'cb-mm2.launch.sh')], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home } });
  assert.equal(out.status, 127);
  assert.match(out.stderr, /mcode not found/);
});

test('every launcher exports the lease agent name for the MCP X-Agent-Name header (bug-c6a65805)', () => {
  const r = run('-x', '-n', 'cb-agentname', '-d', work, '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.match(launch('cb-agentname'), /\nexport VPT_AGENT_NAME=[A-Za-z0-9_-]+:cb-agentname\n/);
});

test('no workers by default: prompt rule, -K opt-in, refusal from a session without -K', () => {
  let r = run('-x', '-n', 'cb-nw', '-d', work, '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(home, 'handovers', 'cb-nw.prompt.md'), 'utf8'), /\*\*No workers\*\*/);
  assert.match(launch('cb-nw'), /export CBSESSION_PARENT=cb-nw\n/);
  assert.match(launch('cb-nw'), /CBSESSION_WORKERS_OK=\n/);
  r = run('-x', '-n', 'cb-w', '-d', work, '-K', '-t', 'x');
  assert.match(fs.readFileSync(path.join(home, 'handovers', 'cb-w.prompt.md'), 'utf8'), /\*\*Workers\*\*/);
  assert.match(launch('cb-w'), /export CBSESSION_WORKERS_OK=1\ncd /);
  // TMUX_TMPDIR: if the refusal ever broke, the real start below could not reach the host's tmux server
  const env = (extra) => ({ CBSESSION_BY: 'owner', PATH: process.env.PATH, HOME: home, TMUX_TMPDIR: home, GHOSTY_STATE_DIR: path.join(home, 'state'), ...extra });
  const go = (extra, ...a) => spawnSync('bash', [SCRIPT, ...a], { encoding: 'utf8', env: env(extra) });
  r = go({ CBSESSION_PARENT: 'boss', CBSESSION_CAP: 'off' }, '-n', 'cb-c0', '-d', work, '-t', 'x');
  assert.equal(r.status, 2); assert.match(r.stderr, /was not started with workers allowed/);
  assert.ok(!fs.existsSync(path.join(home, 'handovers', 'cb-c0.prompt.md')));
  // its dry run works and leaves the files of a real session of that name alone
  const kept = path.join(home, 'handovers', 'cb-c1.prompt.md');
  fs.writeFileSync(kept, 'Goal: the real one.\n');
  r = go({ CBSESSION_PARENT: 'boss', TMPDIR: home }, '-x', '-n', 'cb-c1', '-d', work, '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^launch: ${home}/cbsession-dry\\.\\w+/cb-c1\\.launch\\.sh$`, 'm'));
  assert.equal(fs.readFileSync(kept, 'utf8'), 'Goal: the real one.\n');
  assert.ok(!fs.existsSync(path.join(home, 'handovers', 'cb-c1.launch.sh')));
  assert.equal(go({ CBSESSION_PARENT: 'boss', CBSESSION_WORKERS_OK: '1' }, '-x', '-n', 'cb-c2', '-d', work, '-t', 'x').status, 0);
  assert.equal(go({ CBSESSION_PARENT: 'boss' }, '-x', '-A', '-n', 'cb-c3', '-d', work, '-t', 'x').status, 0);
});

test('a claude session starts on the active Claude account (the rotation reaches cbsession)', () => {
  // bug-6434d8a9: without this every session started here ran on the default account and burned its quota
  const state = path.join(home, 'state');
  const acct = path.join(home, '.claude-accounts', 'team1');
  fs.mkdirSync(acct, { recursive: true });
  fs.writeFileSync(path.join(acct, '.credentials.json'), '{}');
  const accountsFile = path.join(state, 'claude-accounts.json');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(accountsFile, JSON.stringify({ active: 'team1', accounts: [{ id: 'default' }, { id: 'team1', configDir: acct }] }));
  let r = run('-x', '-n', 'cb-acct', '-d', work, '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.match(launch('cb-acct'), new RegExp(`export CLAUDE_CONFIG_DIR=${acct}\\n`));
  assert.match(launch('cb-acct'), /export GHOSTY_CLAUDE_ACCOUNT=team1\n/);
  // the default account: nothing to export, as before
  fs.writeFileSync(accountsFile, JSON.stringify({ active: 'default', accounts: [{ id: 'default' }] }));
  r = run('-x', '-n', 'cb-def', '-d', work, '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!launch('cb-def').includes('CLAUDE_CONFIG_DIR'), 'the default account needs no config dir');
  // an account without a login is not used: the session stays on the default account
  const noLogin = path.join(home, '.claude-accounts', 'nologin');
  fs.mkdirSync(noLogin, { recursive: true });
  fs.writeFileSync(accountsFile, JSON.stringify({ active: 'team1', accounts: [{ id: 'default' }, { id: 'team1', configDir: noLogin }] }));
  r = run('-x', '-n', 'cb-nologin', '-d', work, '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!launch('cb-nologin').includes('CLAUDE_CONFIG_DIR'), 'no login, no account');
  // an API key is its own billing: no account either
  const kd = path.join(home, '.config', 'anthropic'); fs.mkdirSync(kd, { recursive: true });
  fs.writeFileSync(path.join(kd, 'acckey.key'), 'sk-ant-fake\n', { mode: 0o600 });
  fs.writeFileSync(accountsFile, JSON.stringify({ active: 'team1', accounts: [{ id: 'default' }, { id: 'team1', configDir: acct }] }));
  r = runEnv(API_OK, '-x', '-n', 'cb-key', '-d', work, '-b', 'acckey', '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!launch('cb-key').includes('CLAUDE_CONFIG_DIR'), 'the API key billing keeps the default account');
  // another provider is not a Claude session
  r = run('-x', '-n', 'cb-mmacct', '-d', work, '-p', 'minimax', '-t', 'x');
  assert.ok(!launch('cb-mmacct').includes('CLAUDE_CONFIG_DIR'));
  fs.rmSync(accountsFile, { force: true });
});

test('a bot/background cbsession skips reserveForOwner accounts; owner starts keep the active account', () => {
  const home2 = tmp('cbs-res-');
  const work2 = path.join(home2, 'work'); fs.mkdirSync(work2);
  const state = path.join(home2, 'state'); fs.mkdirSync(state, { recursive: true });
  const accounts = [{ id: 'default', label: 'Claude Max' }];
  for (const id of ['team1', 'team2']) {
    const d = path.join(home2, '.claude-accounts', id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, '.credentials.json'), '{}');
    accounts.push({ id, label: id, configDir: d });
  }
  const file = path.join(state, 'claude-accounts.json');
  fs.writeFileSync(file, JSON.stringify({ auto: true, autoSwapSessions: true, active: 'default', accounts, marks: {}, earlyAlerted: false, reserveForOwner: ['default'] }));
  const go = (extra, ...args) => spawnSync('bash', [SCRIPT, '-x', '-d', work2, '-t', 'x', '--local', '--local-reason', 'test', ...args], { encoding: 'utf8',
    env: { CBSESSION_LEGACY_PROVIDER: '1', PATH: process.env.PATH, HOME: home2, GHOSTY_STATE_DIR: state, ...extra } });   // bot starts here ask for this host: the account lookup of a local launch is under test
  const launchText = (name) => fs.readFileSync(path.join(home2, 'handovers', `${name}.launch.sh`), 'utf8');
  const t1 = path.join(home2, '.claude-accounts', 'team1');

  // non-owner (bot/background marker): reserved default skipped, falls through to team1
  let r = go({ CBSESSION_BY: 'bot:discovery' }, '-n', 'res-bot');
  assert.equal(r.status, 0, r.stderr);
  assert.match(launchText('res-bot'), new RegExp(`export CLAUDE_CONFIG_DIR=${t1}\n`));
  assert.match(launchText('res-bot'), /export GHOSTY_CLAUDE_ACCOUNT=team1\n/);

  // owner starts (a terminal's -O or --owner, CBSESSION_OWNER, GHOSTY_STARTED_BY) keep the reserved default active account
  for (const [name, env, args] of [
    ['res-terminal-O', {}, ['-O']],
    ['res-by-owner', { CBSESSION_BY: 'owner' }, []],
    ['res-owner-env', { CBSESSION_OWNER: '1' }, []],
    ['res-started-env', { GHOSTY_STARTED_BY: 'owner' }, []],
    ['res-long', { CBSESSION_BY: 'bot:discovery' }, ['--owner']],
  ]) {
    r = go(env, '-n', name, ...args);
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    assert.ok(!launchText(name).includes('CLAUDE_CONFIG_DIR'), `${name} uses the default account`);
    assert.ok(!launchText(name).includes('GHOSTY_CLAUDE_ACCOUNT'), `${name} sets no account env`);
  }

  // an unattributed run (outside tmux, no CBSESSION_BY) is a bot start: the reserved default is skipped
  r = go({}, '-n', 'res-unattributed');
  assert.equal(r.status, 0, r.stderr);
  assert.match(launchText('res-unattributed'), /export GHOSTY_CLAUDE_ACCOUNT=team1\n/);

  // -O only marks the request as the owner's: a bot-started owner-requested session still skips the reserved default
  r = go({ CBSESSION_BY: 'bot:discovery' }, '-n', 'res-O', '-O');
  assert.equal(r.status, 0, r.stderr);
  assert.match(launchText('res-O'), /export GHOSTY_CLAUDE_ACCOUNT=team1\n/);

  // the active team1 account is not reserved, so a background start uses it
  fs.writeFileSync(file, JSON.stringify({ auto: true, active: 'team1', accounts, marks: {}, reserveForOwner: ['default'] }));
  r = go({ CBSESSION_BY: 'bot:discovery' }, '-n', 'res-active-team1');
  assert.equal(r.status, 0, r.stderr);
  assert.match(launchText('res-active-team1'), /export GHOSTY_CLAUDE_ACCOUNT=team1\n/);

  // team1 has no login: the background lookup falls through to team2
  const noLogin = path.join(home2, '.claude-accounts', 'nologin'); fs.mkdirSync(noLogin, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ auto: true, active: 'default', accounts: [accounts[0], { id: 'team1', label: 'team1', configDir: noLogin }, accounts[2]], marks: {}, reserveForOwner: ['default'] }));
  r = go({ CBSESSION_BY: 'bot:discovery' }, '-n', 'res-team2');
  assert.equal(r.status, 0, r.stderr);
  assert.match(launchText('res-team2'), /export GHOSTY_CLAUDE_ACCOUNT=team2\n/);
  // config without reserveForOwner keeps the active account for a background start too
  fs.writeFileSync(file, JSON.stringify({ auto: true, active: 'default', accounts, marks: {} }));
  r = go({ CBSESSION_BY: 'bot:discovery' }, '-n', 'res-nokey');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!launchText('res-nokey').includes('CLAUDE_CONFIG_DIR'));
  fs.writeFileSync(file, JSON.stringify({ auto: true, active: 'default', accounts, marks: {}, reserveForOwner: ['default'] }));

  // no allowed account with a login: a background start is refused instead of using the reserved default
  fs.writeFileSync(file, JSON.stringify({ auto: true, active: 'default', accounts: [{ id: 'default' }, { id: 'team1', configDir: path.join(home2, '.claude-accounts', 'nologin') }], reserveForOwner: ['default'] }));
  r = go({ CBSESSION_BY: 'bot:discovery' }, '-n', 'res-refused');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /refused: no non-reserved Claude account is available/);
  assert.ok(!fs.existsSync(path.join(home2, 'handovers', 'res-refused.launch.sh')));
  // an owner start with the same config still uses the default account
  r = go({ CBSESSION_BY: 'owner' }, '-n', 'res-owner-ok');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!launchText('res-owner-ok').includes('CLAUDE_CONFIG_DIR'));
});

// The start report comes only once the agent is up: a startup prompt in those seconds was queued for the owner (2026-11-26).
test('a manager start is on record before the tmux session exists; an owner start writes nothing', () => {
  const bin = path.join(home, 'shim'); fs.mkdirSync(bin, { recursive: true });
  const seen = path.join(home, 'at-new-session.jsonl'), state = path.join(home, 'state-early'), children = path.join(state, 'manager-children.jsonl');
  fs.writeFileSync(path.join(bin, 'tmux'), `#!/bin/sh\n[ "$1" = new-session ] && cat "${children}" > "${seen}" 2>/dev/null\nexit 1\n`, { mode: 0o755 });
  const start = (name, by) => spawnSync('bash', [SCRIPT, '-n', name, '-d', work, '-p', 'codex', '-t', 'x', '--local', '--local-reason', 'test'], { encoding: 'utf8', env: { CBSESSION_LEGACY_PROVIDER: '1', PATH: `${bin}:${process.env.PATH}`, HOME: home, GHOSTY_STATE_DIR: state, CBSESSION_BY: by, CBSESSION_CAP: 'off' } });
  start('cb-early', 'manager');
  assert.match(fs.readFileSync(seen, 'utf8'), /"session":"cb-early","by":"manager"/);
  start('cb-early-own', 'dashboard');
  assert.doesNotMatch(fs.readFileSync(children, 'utf8'), /cb-early-own/);
});

test('no -m: a Claude session starts on sonnet (owner 2026-11-28); -m wins; other providers get no default from it', () => {
  let r = run('-x', '-n', 'cb-default', '-d', work, '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.match(launch('cb-default'), /-n cb-default --model sonnet /);
  run('-x', '-n', 'cb-explicit', '-d', work, '-m', 'opus', '-t', 'x');
  assert.match(launch('cb-explicit'), /--model opus /);
  run('-x', '-n', 'cb-codex-default', '-d', work, '-p', 'codex', '-t', 'x');
  assert.doesNotMatch(launch('cb-codex-default'), /sonnet|--model| -m /);
});

test('token audit: -m fable starts on opus unless -F, subagents on sonnet unless haiku or overridden', () => {
  let r = run('-x', '-n', 'cb-fable', '-d', work, '-m', 'fable', '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /-m fable -> opus/);
  assert.match(launch('cb-fable'), /--model opus/);
  assert.match(launch('cb-fable'), /env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_SUBAGENT_MODEL=sonnet /);
  r = run('-x', '-n', 'cb-fable-ok', '-d', work, '-m', 'fable', '-F', '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.match(launch('cb-fable-ok'), /--model fable/);
  r = run('-x', '-n', 'cb-haiku-sub', '-d', work, '-m', 'haiku', '-t', 'x');
  assert.doesNotMatch(launch('cb-haiku-sub'), /CLAUDE_CODE_SUBAGENT_MODEL/);
  r = spawnSync('bash', [SCRIPT, '-x', '-n', 'cb-inherit', '-d', work, '-t', 'x'], { encoding: 'utf8', env: { CBSESSION_BY: 'owner', PATH: process.env.PATH, HOME: home, GHOSTY_STATE_DIR: path.join(home, 'state'), CBSESSION_SUBAGENT_MODEL: 'inherit' } });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(launch('cb-inherit'), /CLAUDE_CODE_SUBAGENT_MODEL/);
});

// Session cap: a bot's local start waits while the server says the box is full, for as long as it takes.
test('a bot start waits while /api/session-cap says held, keeps waiting past CAP_WAIT; owner, off and no server never hold', () => {
  const bin = path.join(home, 'shim-cap'); fs.mkdirSync(bin, { recursive: true });
  const n = path.join(home, 'cap-calls'), log = path.join(home, 'cap-order');
  const held = (free) => fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\ncase "$*" in *session-cap*) echo x >> "${n}"; echo cap >> "${log}"\n  if [ "$(wc -l < "${n}")" -le ${free} ]; then echo '{"held":true,"reasons":["4 sessions working (cap 4)"]}'; else echo '{"held":false,"reasons":[]}'; fi; exit 0;; esac\nexit 7\n`, { mode: 0o755 });
  const reset = () => { fs.writeFileSync(log, ''); fs.writeFileSync(n, ''); };
  const order = () => fs.readFileSync(log, 'utf8').trim().split('\n');
  fs.writeFileSync(path.join(bin, 'tmux'), `#!/bin/sh\n[ "$1" = new-session ] && echo tmux >> "${log}"\nexit 1\n`, { mode: 0o755 });
  const start = (name, extra = {}) => spawnSync('bash', [SCRIPT, '-n', name, '-d', work, '-p', 'codex', '-t', 'x', '--local', '--local-reason=test'], { encoding: 'utf8',
    env: { CBSESSION_LEGACY_PROVIDER: '1', PATH: `${bin}:${process.env.PATH}`, HOME: home, GHOSTY_STATE_DIR: path.join(home, 'state-cap'), CBSESSION_BY: 'bot:kozy', CBSESSION_CAP_POLL: '0', ...extra } });
  held(2); reset();
  let r = start('cb-cap');
  assert.match(r.stderr, /this host is full \(4 sessions working \(cap 4\)\): cb-cap waits for room/);
  assert.equal(r.stderr.match(/waits for room/g).length, 1, 'said once while the reason stays the same');
  assert.deepEqual(order(), ['cap', 'cap', 'cap', 'tmux']);
  held(3); reset();   // past CAP_WAIT it says so and keeps waiting: it does not start anyway
  r = start('cb-cap-long', { CBSESSION_CAP_WAIT: '0' });
  assert.match(r.stderr, /still full after 0 s .*cb-cap-long keeps waiting/);
  assert.doesNotMatch(r.stderr, /anyway/);
  assert.deepEqual(order(), ['cap', 'cap', 'cap', 'cap', 'tmux']);
  held(99);
  for (const extra of [{ CBSESSION_BY: 'owner' }, { CBSESSION_CAP: 'off' }]) {
    reset(); start('cb-cap-skip', extra);
    assert.deepEqual(order(), ['tmux']);
  }
  fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\nexit 7\n', { mode: 0o755 });
  reset(); r = start('cb-cap-down');
  assert.doesNotMatch(r.stderr, /full/); assert.match(fs.readFileSync(log, 'utf8'), /tmux/);
});

// Owner 2026-12-03: every new session starts on Claude Code. -p minimax starts Claude Code on the MiniMax seat
// (same launch as the dashboard); a seat that cannot take it refuses with its reason; the legacy CLI needs the env opt-in.
test('cbsession -p minimax starts Claude Code on the minimax:main seat; a seat not ready refuses', () => {
  const h = tmp('cbs-seat-');
  const w = path.join(h, 'work'); fs.mkdirSync(w);
  const state = path.join(h, 'state'); fs.mkdirSync(state);
  const authDir = path.join(h, '.minimax', 'auth', 'prod', 'en', 'mcode-public'); fs.mkdirSync(authDir, { recursive: true });
  fs.writeFileSync(path.join(authDir, 'auth-state.json'), JSON.stringify({ status: 'authenticated' }));
  const go = (extra, ...a) => spawnSync('bash', [SCRIPT, ...a], { encoding: 'utf8', env: { CBSESSION_BY: 'owner', PATH: process.env.PATH, HOME: h, GHOSTY_STATE_DIR: state, ...extra } });
  // feature off: refused with the reason, nothing silently falls back to the mcode CLI
  let r = go({}, '-x', '-n', 'cb-seat0', '-d', w, '-p', 'minimax', '-t', 'x');
  assert.equal(r.status, 2, r.stderr); assert.match(r.stderr, /unified Claude Code sessions are turned off/);
  fs.writeFileSync(path.join(state, 'unified-sessions.json'), JSON.stringify({ enabled: true, seats: { 'minimax:main': { enabled: true } } }));
  r = go({}, '-x', '-n', 'cb-seat1', '-d', w, '-p', 'minimax', '-m', 'MiniMax-M4', '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /-p minimax starts Claude Code on seat minimax:main/);
  const l = fs.readFileSync(path.join(h, 'handovers', 'cb-seat1.launch.sh'), 'utf8');
  assert.match(l, /GHOSTY_UNIFIED_SEAT='minimax:main'/);
  assert.match(l, /\.local\/bin\/claude --dangerously-skip-permissions -n '?cb-seat1'? --settings '[^']+' --model 'MiniMax-M4' "\$\(cat /);
  assert.doesNotMatch(l, /mcode -m|--remote-control|CLAUDE_CODE_SUBAGENT_MODEL/);
  assert.ok(!fs.readdirSync(state).some((f) => f.endsWith('.settings.json')), 'a dry run writes no settings file into the live state dir');
  // batch: headless claude -p, the answer next to the prompt
  r = go({}, '-x', '-B', '-n', 'cb-seat2', '-d', w, '-p', 'minimax', '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(h, 'handovers', 'cb-seat2.launch.sh'), 'utf8'), / -p "\$\(cat [^)]+\)" --output-format text > '?[^' ]+cb-seat2\.final\.md'?/);
  // -b and a seat do not mix; the legacy CLI stays reachable with the opt-in
  r = go({}, '-x', '-n', 'cb-seat3', '-d', w, '-S', 'minimax:main', '-b', 'team', '-t', 'x');
  assert.equal(r.status, 2); assert.match(r.stderr, /-b does not combine with a seat/);
  r = go({ CBSESSION_LEGACY_PROVIDER: '1', MCODE_NODE_DIR: '/opt/fake-node/bin' }, '-x', '-n', 'cb-seat4', '-d', w, '-p', 'minimax', '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(h, 'handovers', 'cb-seat4.launch.sh'), 'utf8'), /mcode -m '?minimax\/MiniMax-M3'?/);
});

// AI Gateway prepaid seat: cbsession launches Claude Code on the Token Pass model by default, falls back to Sonnet 5.6
// on the balance when the pass is exhausted, and uses Sonnet 5.6 only with --complex/--reviewer; the key is read at
// runtime, never in the launch file.
test('cbsession -S ai-gateway:main and -p ai-gateway launch Claude Code through the gateway without the key in the launch file', () => {
  const h = tmp('cbs-gw-');
  const w = path.join(h, 'work'); fs.mkdirSync(w);
  const state = path.join(h, 'state');
  fs.mkdirSync(path.join(state, 'secrets'), { recursive: true });
  fs.writeFileSync(path.join(state, 'secrets', 'vercel-ai-gateway.env'), 'AI_GATEWAY_API_KEY=synthetic-cbs-gw-key\n', { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'unified-sessions.json'), JSON.stringify({ enabled: true, seats: { 'ai-gateway:main': { enabled: true } } }));
  const credits = (balance, remaining, passOver = {}) => JSON.stringify({
    balance: String(balance),
    token_pass: { granted: '5', remaining: String(remaining), resets_at: new Date(Date.now() + 86400e3).toISOString(), window: { limit: '1', used: '0' }, ...passOver },
    total_used: '0',
  });
  const go = (extra, ...args) => spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8', env: { CBSESSION_BY: 'owner', PATH: process.env.PATH, HOME: h, GHOSTY_STATE_DIR: state, AI_GATEWAY_CREDITS_FIXTURE: credits(5, 5), ...extra },
  });
  const launchOf = (name) => fs.readFileSync(path.join(h, 'handovers', `${name}.launch.sh`), 'utf8');

  let r = go({}, '-x', '-n', 'cb-gw1', '-d', w, '-S', 'ai-gateway:main', '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  const l = launchOf('cb-gw1');
  assert.match(l, /GHOSTY_UNIFIED_SEAT='ai-gateway:main'/);
  assert.match(l, /ANTHROPIC_BASE_URL='https:\/\/ai-gateway\.vercel\.sh\/claude-code'/);
  assert.match(l, /ANTHROPIC_MODEL='deepseek\/deepseek-v4\.1-flash'/, 'default gateway runner uses the Token Pass model');
  assert.match(l, /--model .*deepseek\/deepseek-v4\.1-flash/);
  assert.doesNotMatch(l, /anthropic\/claude-sonnet-5\.6/);
  assert.match(l, /vercel-ai-gateway\.env/);
  assert.doesNotMatch(l, /synthetic-cbs-gw-key/);
  assert.ok(!fs.readdirSync(state).some((f) => f.endsWith('.settings.json')), 'a dry run writes no settings file into the live state dir');

  // -p ai-gateway alias and -B batch (headless one prompt)
  r = go({}, '-x', '-B', '-n', 'cb-gw2', '-d', w, '-p', 'ai-gateway', '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /-p ai-gateway starts Claude Code on seat ai-gateway:main/);
  const l2 = launchOf('cb-gw2');
  assert.match(l2, / -p "\$\(cat [^)]+\)" --output-format text > '?[^' ]+cb-gw2\.final\.md'?/);
  assert.match(l2, /ANTHROPIC_MODEL='deepseek\/deepseek-v4\.1-flash'/);
  assert.doesNotMatch(l2, /synthetic-cbs-gw-key/);

  // Explicit reviewer/complex run (-C and --complex): Sonnet 5.6 on the balance at medium effort, even with pass credit.
  for (const [name, flag, ns] of [['cb-gw4', '-C', '-x'], ['cb-gw5', '--complex', '-x'], ['cb-gw6', '--reviewer', '-x']]) {
    r = go({}, ...ns.split(' '), flag, '-n', name, '-d', w, '-S', 'ai-gateway:main', '-t', 'x');
    assert.equal(r.status, 0, `${flag}: ${r.stderr}`);
    const lc = launchOf(name);
    assert.match(lc, /ANTHROPIC_MODEL='anthropic\/claude-sonnet-5\.6'/, flag);
    assert.match(lc, /--model .*anthropic\/claude-sonnet-5\.6/, flag);
    assert.match(lc, /--effort .*medium/, flag);
    assert.doesNotMatch(lc, /synthetic-cbs-gw-key/);
  }

  // Pass exhausted (remaining <= 0.25, or expired): automatic fallback to Sonnet 5.6 on the balance, medium effort.
  for (const [name, fixture] of [
    ['cb-gw7', credits(5, 0.25)],
    ['cb-gw8', credits(5, 0.1)],
    ['cb-gw9', credits(5, 5, { resets_at: new Date(Date.now() - 60e3).toISOString() })],
    ['cb-gw10', credits(5, 5, { window: { limit: '1', used: '1' } })],
  ]) {
    r = go({ AI_GATEWAY_CREDITS_FIXTURE: fixture }, '-x', '-n', name, '-d', w, '-S', 'ai-gateway:main', '-t', 'x');
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    const lf = launchOf(name);
    assert.match(lf, /ANTHROPIC_MODEL='anthropic\/claude-sonnet-5\.6'/, name);
    assert.match(lf, /--effort .*medium/, name);
  }

  // Both pools exhausted: the launch is refused with the reason.
  r = go({ AI_GATEWAY_CREDITS_FIXTURE: credits(0.1, 0.1) }, '-x', '-n', 'cb-gw11', '-d', w, '-S', 'ai-gateway:main', '-t', 'x');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no usable pool/);

  // No key file: the seat refuses before launch.
  const noKeyState = path.join(h, 'state-nokey'); fs.mkdirSync(noKeyState);
  fs.writeFileSync(path.join(noKeyState, 'unified-sessions.json'), JSON.stringify({ enabled: true, seats: { 'ai-gateway:main': { enabled: true } } }));
  r = go({ GHOSTY_STATE_DIR: noKeyState }, '-x', '-n', 'cb-gw3', '-d', w, '-S', 'ai-gateway:main', '-t', 'x');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /key file/);
});

// sug9224: -p minimax without -m must start MiniMax-M3 with its real 1M window, not the seat's first model (M4, which
// compacts at the 524288 default). The seat code alone was tested before, so the cbsession default could regress unseen.
test('cbsession -p minimax without -m resolves to MiniMax-M3[1m] with a 1000000 compact window', () => {
  const h = tmp('cbs-m3def-');
  const w = path.join(h, 'work'); fs.mkdirSync(w);
  const state = path.join(h, 'state'); fs.mkdirSync(state);
  const authDir = path.join(h, '.minimax', 'auth', 'prod', 'en', 'mcode-public'); fs.mkdirSync(authDir, { recursive: true });
  fs.writeFileSync(path.join(authDir, 'auth-state.json'), JSON.stringify({ status: 'authenticated' }));
  fs.writeFileSync(path.join(state, 'unified-sessions.json'), JSON.stringify({ enabled: true, seats: { 'minimax:main': { enabled: true } } }));
  const go = (...a) => spawnSync('bash', [SCRIPT, ...a], { encoding: 'utf8', env: { CBSESSION_BY: 'owner', PATH: process.env.PATH, HOME: h, GHOSTY_STATE_DIR: state } });
  const r = go('-x', '-n', 'cb-m3def', '-d', w, '-p', 'minimax', '-t', 'x');
  assert.equal(r.status, 0, r.stderr);
  const l = fs.readFileSync(path.join(h, 'handovers', 'cb-m3def.launch.sh'), 'utf8');
  assert.match(l, /--model 'MiniMax-M3\[1m\]'/);
  assert.match(l, /ANTHROPIC_MODEL='MiniMax-M3\[1m\]'/);
  assert.match(l, /CLAUDE_CODE_AUTO_COMPACT_WINDOW=1000000(\s|$)/);
  assert.doesNotMatch(l, /MiniMax-M4|AUTO_COMPACT_WINDOW=524288/);
  // an explicit untagged M4 keeps the 524288 default: only a tagged model gets 1M
  const r4 = go('-x', '-n', 'cb-m4', '-d', w, '-p', 'minimax', '-m', 'MiniMax-M4', '-t', 'x');
  assert.equal(r4.status, 0, r4.stderr);
  assert.match(fs.readFileSync(path.join(h, 'handovers', 'cb-m4.launch.sh'), 'utf8'), /CLAUDE_CODE_AUTO_COMPACT_WINDOW=524288/);
});
