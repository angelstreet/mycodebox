// scripts/live-checkout-guard.js: no branch switch in the live dashboard checkout (2026-11-28), through the installed hook too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liveCheckoutSwitch } from '../scripts/live-checkout-guard.js';
import { guardCommand } from '../scripts/session-guard-hook.js';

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
