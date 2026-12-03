// scripts/live-checkout-guard.js: no branch switch in the live dashboard checkout (2026-11-28), through the installed hook too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liveCheckoutSwitch, liveCheckoutPath, liveCheckoutWrite } from '../scripts/live-checkout-guard.js';
import { guardCommand, guardToolPath } from '../scripts/session-guard-hook.js';

const live = '/home/u/ghosty-sessions', wt = '/home/u/wt-a';
const there = new Set([live, `${live}/.git`, `${live}/public`, wt, `${wt}/.git`, '/home/u']);
const run = (c, cwd = live) => liveCheckoutSwitch(c, { cwd, live, home: '/home/u', exists: (p) => there.has(p), isFile: (p) => p === `${live}/server.js` });

test('a branch switch in the live checkout is refused, also through a failed cd', () => {
  for (const c of [
    'cd /home/u/gone; git fetch -q origin; git switch -q --detach origin/main',   // the 2026-11-28 command
    'cd /home/u/gone\ngit checkout -b x', 'cd /home/u/gone && ls; git switch x',
    'git switch -c fix/x', 'git checkout other-branch', 'git checkout --detach origin/main', 'git checkout -f', 'git checkout .',
    'git checkout --detach 0dd812fb6ae7',   // no -C: not the rollback form
    `git -C ${live} switch x`, 'git -C ~/ghosty-sessions checkout -B main origin/main', `cd ${wt} && cd $HOME/ghosty-sessions && git switch x`,
    'D=~/ghosty-sessions; git -C "$D" checkout x', '(cd /home/u/wt-a && ls); git switch x', 'timeout 30 git -c a=b switch x 2>&1 | tail -1', 'gh pr checkout 12',
  ]) assert.ok(run(c), c);
  assert.ok(run('git switch x', `${live}/public`), 'a folder inside the checkout');
});

test('worktrees, reads, text, file restores, going back to main and the lane rollback pass', () => {
  for (const c of [
    `cd ${wt} || exit 1; git switch x`, `cd ${wt}; git checkout -b y`, 'cd /home/u/gone || exit 1; git switch x', 'cd /home/u/gone && git switch x',
    'set -e; cd /home/u/gone; git switch x', `git -C ${wt} switch x`, 'cd "$UNKNOWN"; git switch x', 'git worktree add /home/u/new -b z; cd /home/u/new; git switch z2',
    'git switch main', 'git checkout -q main', 'git checkout -- server.js', 'git checkout origin/main -- docs/MAP.md', 'git checkout server.js', 'git switch --help',
    'git status; git log --oneline | head', 'grep -rn "git switch x" docs', 'git commit -m "docs: never git checkout here; git switch x"', 'echo done # ; git switch x',
    `git -C ${live} checkout --detach 0dd812fb6ae7 && cd ${live} && scripts/safe-restart.sh`,
  ]) assert.equal(run(c), null, c);
  assert.equal(run('git switch x', wt), null, 'a session working in its worktree');
});

test('guardCommand: the rule, a heredoc that only writes a file, and the switch-off by rule name', () => {
  const root = '/nowhere-live';
  assert.equal(guardCommand('git switch x', { cwd: root, live: root }).rule, 'live-checkout');
  assert.equal(guardCommand("cat > /tmp/a.sh <<'EOF'\ngit switch x\nEOF", { cwd: root, live: root }), null);
  assert.equal(guardCommand('git switch x', { cwd: root, live: root, override: 'live-checkout' }), null);
});

test('the installed hook refuses the call, taking the folder from the hook input', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const call = (command) => {
    const env = { ...process.env, GHOSTY_LIVE_CHECKOUT: root };
    delete env.GHOSTY_GUARD_OVERRIDE;
    return spawnSync(process.execPath, [join(root, 'scripts', 'session-guard-hook.js')], { input: JSON.stringify({ cwd: root, tool_input: { command } }), encoding: 'utf8', env }).stdout;
  };
  assert.match(call('git switch some-branch'), /"permissionDecision":"deny".*live-checkout/);
  assert.equal(call('git status'), '');
});

// ---- a write into the live checkout (2026-12-03) ----
test('a write into the live checkout is refused: a file tool target, a shell write, a redirect', () => {
  const w = (paths, cwd = live) => liveCheckoutPath(paths, { cwd, live, home: '/home/u' });
  assert.equal(w([`${live}/server.js`]), `${live}/server.js`);
  assert.equal(w([`${live}/public/app.js`]), `${live}/public/app.js`);
  assert.equal(w(['server.js'], `${live}/public`), 'server.js');   // relative to the folder the command runs in
  assert.equal(w([`${live}-other/x.js`]), null, 'a folder that only starts with the same letters');
  assert.equal(w([`${wt}/server.js`]), null, 'a worktree');
  assert.equal(w(['/tmp/x.js']), null);
  assert.equal(w([]), null);
  assert.equal(w([`${live}/server.js`], ''), `${live}/server.js`, 'an absolute path stands on its own');

  const c = (cmd, cwd = live) => liveCheckoutWrite(cmd, { cwd, live, home: '/home/u' });
  assert.ok(c(`sed -i 's/a/b/' ${live}/server.js`));
  assert.ok(c(`sed -i 's/a/b/' server.js`));
  assert.ok(c(`tee ${live}/public/style.css`));
  assert.ok(c(`echo x > ${live}/notes.md`));
  assert.ok(c(`cp /tmp/a ${live}/a`));
  assert.ok(c(`touch ${live}/a`));
  assert.ok(c(`cd ${live} && rm -rf public`));
  assert.ok(c(`cd ${live} && echo x > notes.md`), 'a relative write after a cd into the live checkout');
  assert.ok(c(`cd ${live}/public && echo x > app.js`));
  assert.ok(c(`cd /home/u/gone; sed -i s/a/b/ ${live}/x.js`));
  assert.ok(c(`echo x >> ${live}/log.txt`));
});

test('the writes that belong elsewhere pass: a worktree, /tmp, a read, the lane rollback', () => {
  const c = (cmd, cwd = live) => liveCheckoutWrite(cmd, { cwd, live, home: '/home/u' });
  for (const cmd of [
    `sed -i 's/a/b/' ${wt}/server.js`, `echo x > /tmp/a.md`, 'cat server.js', 'git status', 'git log --oneline',
    `git -C ${live} checkout --detach 0dd812fb6ae7 && cd ${live} && scripts/safe-restart.sh`,
    'git checkout -- server.js', `cd ${wt} && sed -i s/a/b/ server.js`, 'npm test -- test/a.test.js',
    'cmd 2>&1', 'echo done >&2',
  ]) assert.equal(c(cmd), null, cmd);
  assert.equal(c('echo x > notes.md', wt), null, 'a relative write outside the live checkout');
});

test('guardCommand and the file tools: a write in the live checkout is refused, a read is not', () => {
  const root = '/nowhere-live';
  assert.equal(guardCommand(`sed -i s/a/b/ ${root}/server.js`, { cwd: root, live: root }).rule, 'live-checkout-write');
  assert.equal(guardCommand(`sed -i s/a/b/ ${root}/server.js`, { cwd: root, live: root, override: 'live-checkout-write' }), null, 'its own override turns it off');
  assert.equal(guardCommand(`sed -i s/a/b/ ${root}/server.js`, { cwd: root, live: root, override: 'live-checkout' }).rule, 'live-checkout-write', 'the switch rule has its own name');
  assert.equal(guardToolPath([`${root}/server.js`], { cwd: root, live: root, tool: 'Edit' }).rule, 'live-checkout-write');
  assert.equal(guardToolPath([`${root}/server.js`], { cwd: root, live: root, tool: 'Read' }), null, 'a read is not a write');
  assert.equal(guardToolPath([`${root}/server.js`], { cwd: root, live: root }).rule, 'live-checkout-write', 'no tool name: fail safe');
});

test('the installed hook refuses a write into the live checkout, from a file tool and from a command', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const call = (input) => {
    const env = { ...process.env, GHOSTY_LIVE_CHECKOUT: root };
    delete env.GHOSTY_GUARD_OVERRIDE;
    return spawnSync(process.execPath, [join(root, 'scripts', 'session-guard-hook.js')], { input: JSON.stringify(input), encoding: 'utf8', env }).stdout;
  };
  assert.match(call({ cwd: root, tool_name: 'Edit', tool_input: { file_path: join(root, 'server.js') } }), /"permissionDecision":"deny".*live-checkout-write/);
  assert.match(call({ cwd: root, tool_name: 'Bash', tool_input: { command: `echo x > ${join(root, 'notes.md')}` } }), /"permissionDecision":"deny".*live-checkout-write/);
  assert.equal(call({ cwd: root, tool_name: 'Read', tool_input: { file_path: join(root, 'server.js') } }), '');
  assert.equal(call({ cwd: root, tool_name: 'Edit', tool_input: { file_path: '/tmp/other.js' } }), '');
});
