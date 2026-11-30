// A fetch that meets a worktree still being added fails with "bad object worktrees/<id>/HEAD" (bug-3e9af435): it is run again, nothing else is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { retryHalfWorktree } from '../integration-lane.js';

const HALF = { code: 128, out: '', err: 'fatal: bad object worktrees/int-1a2b-l/HEAD\nerror: /tmp/x/demo-repo.git did not send all necessary objects' };
const OK = { code: 0, out: '', err: '' };
const script = (...results) => { const f = async () => { f.calls++; return results[Math.min(f.calls, results.length) - 1]; }; f.calls = 0; return f; };
const noWait = { sleep: async () => {} };

test('the half-added worktree error is retried until the fetch works', async () => {
  const run = script(HALF, HALF, OK);
  assert.equal(await retryHalfWorktree(run, noWait), OK);
  assert.equal(run.calls, 3);
});

test('bounded: an error that stays is returned', async () => {
  const run = script(HALF);
  assert.equal(await retryHalfWorktree(run, noWait), HALF);
  assert.equal(run.calls, 5);
});

test('any other failure is returned at once', async () => {
  for (const err of ['fatal: could not read from remote repository', 'fatal: bad object refs/heads/main']) {
    const run = script({ code: 128, out: '', err });
    await retryHalfWorktree(run, noWait);
    assert.equal(run.calls, 1, err);
  }
});
