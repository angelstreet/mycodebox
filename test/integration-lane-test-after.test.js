// Ship first, test after (owner 2026-11-30, mycodebox: "we ship and test afterwards"): a repo with `testAfter` and no `test`
// merges and deploys untested; once deployed its new target is tested in the background. Red returns every covered request
// after its deploy (fix forward); nothing is reverted; a run cut by a restart runs again from start().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createIntegrationLane, validateConfig } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const tick = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await tick(5); }
  throw new Error('condition not met in time');
}
const deploys = () => { let n = 0; return { request: async () => ({ id: `d${++n}` }), wait: async () => ({ ok: true, version: 'v' }) }; };
const mk = (w, cfg, stateDir = tmp('lane-after-')) => {
  const lane = createIntegrationLane({ stateDir, config: { repos: { 'env-a': w.cfg({ deploy: { env: 'env-a', defaultScope: 'server' }, ...cfg }) } },
    deploys: deploys(), pollMs: 5, sleep: () => tick(1), testAfterDelayMs: 1 });
  lane.start();
  return lane;
};

test('validateConfig: testAfter is a command string or null', () => {
  const ok = validateConfig({ repos: { a: { clone: '/x', testAfter: 'npm test' } } });
  assert.equal(ok.repos.a.testAfter, 'npm test');
  const bad = validateConfig({ repos: { a: { clone: '/x', testAfter: 3 } } });
  assert.ok(bad.errors.some((e) => /testAfter/.test(e)));
});

test('no lane test: merged and deployed at once, then tested after the deploy (green: stays deployed)', async () => {
  const w = makeWorld();
  const marker = path.join(tmp('lane-after-m-'), 'ran');
  w.branch('feat-a', { 'a.js': 'a\n' });
  const lane = mk(w, { testAfter: `echo "$V2_BASE_SHA" > ${marker}` });
  const r = lane.enqueue({ repo: 'env-a', branch: 'feat-a', session: 's1', deploy: 'server' });
  await until(() => lane.get(r.id).state === 'deployed');
  assert.ok(!lane.get(r.id).steps.some((s) => s.name === 'test'), 'no test before the merge');
  await until(() => lane.get(r.id).testAfterResult);
  const x = lane.get(r.id);
  assert.equal(x.testAfterResult.ok, true); assert.equal(x.state, 'deployed'); assert.equal(x.testAfter, undefined);
  assert.match(fs.readFileSync(marker, 'utf8'), /^[0-9a-f]{40}$/m, 'the test ran with the target before the merge as its base');
  lane.stop();
});

test('red after the deploy: the request is returned after its deploy, told to fix forward, nothing reverted', async () => {
  const w = makeWorld();
  w.branch('feat-b', { 'b.js': 'b\n' });
  const lane = mk(w, { testAfter: 'echo "✖ the widget renders"; exit 1' });
  const r = lane.enqueue({ repo: 'env-a', branch: 'feat-b', session: 's2', deploy: 'server' });
  await until(() => lane.get(r.id).state === 'returned_after_deploy');
  const x = lane.get(r.id);
  assert.equal(x.testAfterResult.ok, false);
  assert.match(x.reason, /tests after the deploy red/); assert.match(x.reason, /fix forward/);
  lane.stop();
});

test('a pending test after the deploy runs again when the lane starts (a self-deploy restart cut it)', async () => {
  const w = makeWorld();
  const stateDir = tmp('lane-after-r-');
  w.branch('feat-c', { 'c.js': 'c\n' });
  const gate = path.join(tmp('lane-after-g-'), 'go');
  // first lane: the test waits for a file that never comes before stop(); the request stays pending
  const lane = mk(w, { testAfter: `while [ ! -e ${gate} ]; do sleep 0.05; done` }, stateDir);
  const r = lane.enqueue({ repo: 'env-a', branch: 'feat-c', session: 's3', deploy: 'server' });
  await until(() => lane.get(r.id).state === 'deployed');
  lane.stop();
  assert.equal(lane.get(r.id).testAfter, 'pending');
  fs.writeFileSync(gate, '');
  await lane.idle();   // the cut run ends before the next lane uses the same state dir and worktree path (it raced it under load)
  const again = mk(w, { testAfter: 'true' }, stateDir);
  await until(() => again.get(r.id)?.testAfterResult);
  assert.equal(again.get(r.id).testAfterResult.ok, true);
  again.stop();
});
