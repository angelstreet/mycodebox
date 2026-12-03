// The lane's wait holds until the lane has no work left for the request: a request that is deployed but whose test after
// the deploy has not run yet is not settled (owner 2026-12-02: `integrate wait` returned at the deploy, so the session
// read the status again for the result of that test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationLane, requestSettled } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const infra = { 'src.js': 'export const a = 1;\n' };   // a neutral path: no CI/deploy/infra file, so no approval is held

test('a deployed request whose test after the deploy has not run yet is not settled', () => {
  assert.equal(requestSettled({ state: 'deployed', testAfter: 'pending' }), false, 'the lane still has work for it');
  assert.equal(requestSettled({ state: 'deployed' }), true);
  assert.equal(requestSettled({ state: 'merged' }), true);
  assert.equal(requestSettled({ state: 'running', testAfter: 'pending' }), false);
});

test('the lane holds the wait of a deployed request until its test after the deploy has run', async () => {
  const w = makeWorld(); w.branch('infra', infra);
  const deploys = { request: async () => ({ id: 'dep-1' }), wait: async () => ({ ok: true, version: 'v1', coveredRef: 'main' }) };
  const lane = createIntegrationLane({ stateDir: tmp('lane-wait-'), config: { repos: { 'env-a': w.cfg({ testAfter: 'sleep 3', conventions: [], deploy: { env: 'test-env' } }) } },
    deploys, notify: () => {}, managerItem: () => {}, journal: () => {}, pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)), testAfterDelayMs: 10 });
  lane.start();
  try {
    const id = lane.enqueue({ repo: 'env-a', branch: 'infra', deploy: 'server' }).id;   // no session: the request is not held for an approval
    const deployed = await lane.wait(id, 30000);
    assert.equal(deployed.state, 'deployed', `the request is deployed: ${deployed.reason} / ${deployed.tail}`);
    assert.equal(deployed.testAfter, 'pending', 'its test after the deploy has not run yet');
    const t0 = Date.now();
    const settled = await lane.wait(id, 30000);
    const held = Date.now() - t0;
    assert.ok(held >= 1500, `the wait held until the test after the deploy had run (${held} ms)`);
    assert.ok(settled.testAfterResult, 'the wait returns with the result of the test after the deploy');
    assert.equal(settled.testAfter, undefined, 'the request is settled now');
  } finally { lane.stop(); }
});

test('a repo with waitForTestAfter false settles at the deploy; the test after still runs and reports', async () => {
  assert.equal(requestSettled({ state: 'deployed', testAfter: 'pending' }, { waitForTestAfter: false }), true);
  assert.equal(requestSettled({ state: 'deployed', testAfter: 'pending' }, {}), false, 'the default still waits');
  assert.equal(requestSettled({ state: 'running', testAfter: 'pending' }, { waitForTestAfter: false }), false, 'only a final request settles');
  const w = makeWorld(); w.branch('infra', infra);
  const deploys = { request: async () => ({ id: 'dep-1' }), wait: async () => ({ ok: true, version: 'v1', coveredRef: 'main' }) };
  const lane = createIntegrationLane({ stateDir: tmp('lane-wait-fast-'), config: { repos: { 'env-a': w.cfg({ testAfter: 'sleep 3', waitForTestAfter: false, conventions: [], deploy: { env: 'test-env' } }) } },
    deploys, notify: () => {}, managerItem: () => {}, journal: () => {}, pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)), testAfterDelayMs: 10 });
  lane.start();
  try {
    const id = lane.enqueue({ repo: 'env-a', branch: 'infra', deploy: 'server' }).id;
    const t0 = Date.now();
    const deployed = await lane.wait(id, 30000);
    assert.equal(deployed.state, 'deployed');
    assert.equal(deployed.testAfter, 'pending', 'the test after the deploy is still to come');
    const again = await lane.wait(id, 30000);
    assert.ok(Date.now() - t0 < 1500, `the wait did not hold for the test after the deploy (${Date.now() - t0} ms)`);
    assert.equal(again.testAfter, 'pending');
  } finally { lane.stop(); }
});
