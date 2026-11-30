// The status list's Git lookup: one origin read per repository, and a failed read is never taken as an answer. Fake names only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitInfo } from '../git-info.js';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'git-info-')));
after(() => rmSync(base, { recursive: true, force: true }));
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
const sh = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { env });
const exec = promisify(execFile);
function setup(name, url) {
  const dir = join(base, name);
  execFileSync('git', ['init', '-q', '-b', 'main', dir], { env });
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'x');
  if (url) sh(dir, 'remote', 'add', 'origin', url);
  return dir;
}
function lookup(fail = () => null) {
  const calls = [];
  const info = createGitInfo({ run: async (cwd, args) => {
    calls.push(args[0]);
    const broken = fail(args);
    if (broken) throw broken;
    return (await exec('git', ['-C', cwd, ...args], { env })).stdout.trim();
  } });
  return { info, originReads: () => calls.filter((c) => c === 'remote').length };
}

test('worktrees of one repository share one origin read, until the remote address changes', async () => {
  const dir = setup('app', 'https://github.com/fake/first.git'), wt = join(base, 'app-topic');
  sh(dir, 'worktree', 'add', '-q', '-b', 'topic', wt);
  const { info, originReads } = lookup();
  const [a, b] = await Promise.all([info(dir), info(wt)]);
  await info(dir);
  assert.deepEqual([a.project, b.project, b.worktree, b.branch, a.github], ['first', 'first', 'app-topic', 'topic', true]);
  assert.equal(originReads(), 1);
  sh(dir, 'remote', 'set-url', 'origin', 'https://github.com/fake/second.git');
  assert.equal((await info(wt)).project, 'second');
  assert.equal(originReads(), 2);
});

test('dirty and branch are read every time', async () => {
  const dir = setup('live'), { info } = lookup();
  writeFileSync(join(dir, 'f'), '1');
  assert.equal((await info(dir)).dirty, false);
  sh(dir, 'add', 'f');
  sh(dir, 'checkout', '-q', '-b', 'other');
  const g = await info(dir);
  assert.deepEqual([g.dirty, g.branch], [true, 'other']);
});

test('no remote: the folder names the project, and that answer is reused', async () => {
  const dir = setup('solo'), { info, originReads } = lookup();
  for (let i = 0; i < 2; i++) assert.deepEqual([(await info(dir)).project, (await info(dir)).failed], ['solo', false]);
  assert.equal(originReads(), 1);
  sh(dir, 'remote', 'add', 'origin', '/fake/path/named.git');
  assert.equal((await info(dir)).project, 'named');
});

test('a failed origin read is reported as failed and not kept', async () => {
  const dir = setup('flaky', 'https://github.com/fake/real.git');
  let broken = true;
  const { info } = lookup((args) => (broken && args[0] === 'remote' ? Object.assign(new Error('timeout'), { killed: true, code: null }) : null));
  const bad = await info(dir);
  assert.deepEqual([bad.project, bad.failed], [null, true]);
  broken = false;
  assert.equal((await info(dir)).project, 'real');
});

test('Git saying "not a repository" is an answer, not a failure', async () => {
  const { info } = lookup();
  const g = await info(base);
  assert.deepEqual([g.project, g.failed], [null, false]);
});
