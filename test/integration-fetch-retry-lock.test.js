// deploy-pull's fetch is tried again when it lost a ref-lock race with another fetch of the same clone (2026-11-30).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchRetryLock } from '../integration-lane.js';

const LOCK = "error: cannot lock ref 'refs/remotes/origin/main': is at d5122de but expected 8388b64";
const seq = (...rs) => { let i = 0; const calls = []; return { calls, fetch: async () => { calls.push(i); return rs[Math.min(i++, rs.length - 1)]; } }; };

test('a ref-lock error is retried and the next fetch wins', async () => {
  const f = seq({ code: 1, err: LOCK }, { code: 0, out: '' });
  const r = await fetchRetryLock(f.fetch, { sleep: async () => {} });
  assert.equal(r.code, 0); assert.equal(f.calls.length, 2);
});

test('any other fetch error is returned at once', async () => {
  const f = seq({ code: 128, err: 'fatal: could not read from remote repository' });
  const r = await fetchRetryLock(f.fetch, { sleep: async () => {} });
  assert.equal(r.code, 128); assert.equal(f.calls.length, 1);
});

test('a lock that never clears gives up after the tries', async () => {
  const f = seq({ code: 1, err: LOCK });
  const r = await fetchRetryLock(f.fetch, { tries: 3, sleep: async () => {} });
  assert.equal(r.code, 1); assert.equal(f.calls.length, 3);
});
