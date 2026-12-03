// session-worktree.js: a session the dashboard starts in the main checkout of a repository opens in its own worktree with the
// checkout's packages (owner 2026-12-03); anything else keeps the folder it was given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { sessionWorktree } from '../session-worktree.js';
import { tmp } from './helpers-tmp.js';

const exec = promisify(execFile);
const git = (cwd, ...a) => exec('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]).then((r) => r.stdout.trim());
const gitSync = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'pipe' });
const run = (home, dir, name, over = {}) => sessionWorktree({ dir, name, home, git: (args, cwd) => exec('git', args, { cwd }), exec, ...over });

function repo(home, origin = true) {
  const main = path.join(home, 'myrepo');
  fs.mkdirSync(path.join(main, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(main, 'node_modules', 'ws'), { recursive: true });
  fs.writeFileSync(path.join(main, 'package-lock.json'), '{ "lockfileVersion": 3 }');
  fs.writeFileSync(path.join(main, 'node_modules', 'ws', 'index.js'), 'module.exports = 1;');
  fs.writeFileSync(path.join(main, 'a.txt'), 'a');
  fs.writeFileSync(path.join(main, '.gitignore'), 'node_modules/\n');
  execFileSync('git', ['init', '-q', '-b', 'main', main]);
  gitSync(main, 'add', '-A'); gitSync(main, 'commit', '-q', '-m', 'init');
  if (origin) {   // a bare "origin" whose main is one commit behind nothing: origin/main exists
    const bare = path.join(home, 'origin.git');
    execFileSync('git', ['init', '-q', '--bare', bare]);
    gitSync(main, 'remote', 'add', 'origin', bare); gitSync(main, 'push', '-q', 'origin', 'main');
  }
  return main;
}
test('a main checkout gets a worktree ~/<repo>-<name> on feat/<name> from origin/main, the subdir is kept, packages are copied', async () => {
  const home = tmp('ses-wt-'); const main = repo(home);
  const r = await run(home, path.join(main, 'sub'), 'Fix.X');
  const wt = path.join(home, 'myrepo-Fix.X');
  assert.equal(r.worktree, wt); assert.equal(r.branch, 'feat/fix-x'); assert.equal(r.created, true); assert.equal(r.packages, 'copied');
  assert.equal(r.dir, path.join(wt, 'sub'));
  assert.equal(await git(wt, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feat/fix-x');
  assert.equal(await git(wt, 'rev-parse', 'HEAD'), await git(main, 'rev-parse', 'origin/main'));
  assert.ok(fs.lstatSync(path.join(wt, 'node_modules')).isDirectory(), 'a real directory, not a link to the checkout');
  assert.equal(fs.readFileSync(path.join(wt, 'node_modules', 'ws', 'index.js'), 'utf8'), 'module.exports = 1;');
  assert.ok(fs.existsSync(path.join(wt, 'a.txt')));
  // again: the same worktree is reused, nothing is made twice
  const again = await run(home, main, 'Fix.X');
  assert.equal(again.worktree, wt); assert.equal(again.created, false); assert.equal(again.dir, wt);
  assert.equal((await git(main, 'worktree', 'list')).split('\n').length, 2);
});

test('the branch is taken again when its folder is gone; with no origin the base is main', async () => {
  const home = tmp('ses-wt-'); const main = repo(home, false);
  const r = await run(home, main, 'task9');
  assert.equal(r.branch, 'feat/task9'); assert.equal(r.packages, 'copied');
  assert.equal(await git(r.worktree, 'rev-parse', 'HEAD'), await git(main, 'rev-parse', 'main'));
  fs.rmSync(r.worktree, { recursive: true });
  gitSync(main, 'worktree', 'prune');
  const back = await run(home, main, 'task9');
  assert.equal(back.created, true);
  assert.equal(await git(back.worktree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feat/task9');
});

test('a linked worktree, a folder outside git, a name on the no-worktree list and a failing git keep the given folder', async () => {
  const home = tmp('ses-wt-'); const main = repo(home);
  const linked = path.join(home, 'linked');
  gitSync(main, 'worktree', 'add', '-q', linked, '-b', 'other');
  assert.deepEqual(await run(home, linked, 'x1'), { dir: linked, worktree: null, branch: null, created: false, packages: 'none' });
  const plain = path.join(home, 'plain'); fs.mkdirSync(plain);
  assert.equal((await run(home, plain, 'x2')).dir, plain);
  fs.mkdirSync(path.join(home, '.config', 'cbsession'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'cbsession', 'no-worktree'), `${fs.realpathSync(main)}\n`);
  assert.equal((await run(home, main, 'x3')).worktree, null, 'listed: starts in place');
  fs.rmSync(path.join(home, '.config', 'cbsession', 'no-worktree'));
  const broken = await run(home, main, 'x4', { git: async () => { throw new Error('git: command not found'); } });
  assert.equal(broken.dir, main, 'a failing git never refuses the start');
  assert.equal(fs.existsSync(path.join(home, 'myrepo-x4')), false);
});

test('with no install to copy, the lockfile is installed; a folder of that name that is not a worktree is not used', async () => {
  const home = tmp('ses-wt-'); const main = repo(home);
  fs.rmSync(path.join(main, 'node_modules'), { recursive: true });
  const ran = [];
  const r = await run(home, main, 'x5', { exec: async (cmd, args, o) => { ran.push([cmd, ...args, o.cwd]); } });
  assert.equal(r.packages, 'installed');
  assert.deepEqual(ran, [['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund', path.join(home, 'myrepo-x5')]]);
  const home2 = tmp('ses-wt-'); const main2 = repo(home2);
  fs.mkdirSync(path.join(home2, 'myrepo-x6'));
  assert.equal((await run(home2, main2, 'x6')).dir, main2, 'a plain folder of the worktree\'s name: the session keeps its folder');
});
