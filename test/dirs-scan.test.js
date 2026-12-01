import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { scanDirs } from '../dirs-scan.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const pool = async (items, n, fn) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); })); };
const sh = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const repo = (dir) => { mkdirSync(dir, { recursive: true }); sh('-C', dir, 'init', '-q', '-b', 'main'); sh('-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'x'); };

test('scanDirs lists repos and worktrees, asking each repository for its worktrees once', async (t) => {
  // the home must not sit under a folder called tmp*: pickableProject reads only the part below it
  const home = realpathSync(makeTmp('dirs-scan-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  repo(join(home, 'solo'));
  repo(join(home, 'ghosty-sessions'));
  repo(join(home, 'integration-lane', 'mycodebox'));   // the lane's own checkout is never offered
  repo(join(home, 'main'));
  sh('-C', join(home, 'main'), 'worktree', 'add', '-q', '-b', 'feat/a', join(home, 'main-a'));
  sh('-C', join(home, 'main'), 'worktree', 'add', '-q', '--detach', join(home, 'deep/er/than/the/walk'));
  repo(join(home, 'tmp-tests', 'fixture'));
  repo(join(home, 'tmp-tests', 'hidden-main'));   // a throwaway repo whose worktree is a real project
  sh('-C', join(home, 'tmp-tests', 'hidden-main'), 'worktree', 'add', '-q', '-b', 'feat/b', join(home, 'a', 'b', 'c', 'real'));
  mkdirSync(join(home, 'main', 'sub'));
  const calls = [];
  const scan = () => scanDirs({ home, pool, paneCwds: async () => [join(home, 'main', 'sub'), '/etc'], git: async (a) => { calls.push(a.slice(2).join(' ') + ' @ ' + a[1]); return sh(...a); } });
  const got = Object.fromEntries((await scan()).map((x) => [x.path.slice(home.length + 1), [x.branch, x.git, x.worktree]]));
  assert.deepEqual(got, {
    solo: ['main', true, false], 'ghosty-sessions': ['main', true, false], main: ['main', true, false], 'main-a': ['feat/a', true, true],
    'deep/er/than/the/walk': [null, true, true], 'a/b/c/real': ['feat/b', true, true], 'main/sub': ['main', false, false],
  });
  assert.equal(calls.filter((c) => c.startsWith('worktree list')).length, 2);   // main and hidden-main, none for solo, fixture or a linked checkout
  assert.ok(calls.every((c) => /^(worktree list|rev-parse --abbrev-ref HEAD) /.test(c)), calls.join('\n'));

  assert.equal((await scan()).find((x) => x.path === join(home, 'ghosty-sessions')).name, 'mycodebox');

  sh('-C', join(home, 'solo'), 'worktree', 'add', '-q', '-b', 'feat/new', join(home, 'solo-new'));   // a first worktree shows on the next scan
  assert.ok((await scan()).some((x) => x.path === join(home, 'solo-new')));
  sh('-C', join(home, 'solo'), 'worktree', 'remove', join(home, 'solo-new'));
  assert.ok(!(await scan()).some((x) => x.path === join(home, 'solo-new')));
});
