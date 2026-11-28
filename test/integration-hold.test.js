// The 60 s hold on a re-sent branch stays only where it can save a CI run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationLane, pushStartsRun } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const tick = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await tick(2); }
  throw new Error('condition not met in time');
}

test('pushStartsRun: only a missing push event or a tag-only push is a no', () => {
  for (const y of [
    'on:\n  workflow_dispatch:\njobs: {}\n',
    'on:\n  pull_request:\n    branches: [main]\n  schedule:\n    - cron: "7 * * * *"\n',
    'on:\n  # push is not used\n  workflow_dispatch:\n    inputs:\n      push:\n        type: string\n',
    "on:\n  push:\n    tags: ['v*']\n  workflow_dispatch:\n",
    'on: [pull_request, workflow_dispatch]\n',
    'on: workflow_dispatch\n',
    'on:\n- workflow_dispatch\n',
  ]) assert.equal(pushStartsRun(y), false, y);
  for (const y of [
    'on:\n  push:\n    branches: [main]\n',
    'on:\n  push:\n  pull_request:\n',
    "on:\n  push:\n    branches-ignore: ['claude/**']\n",
    "on:\n  push:\n    paths: ['a/**']\n",
    "on:\n  push:\n    branches: [main]\n    tags: ['v*']\n",
    'on: push\n', 'on: [push, pull_request]\n', 'on:\n- push\n', '"on":\n  push:\n',
    'on: { push: {} }\n', 'on: [\n  push\n]\n', 'on:\n  push: *anchor\n', 'jobs: {}\n', '', 'on:\n',
  ]) assert.equal(pushStartsRun(y), true, y);
});

// a first request, then a re-send of the same branch with the default window (no settleMs configured)
async function resend(files, extra = {}) {
  const w = makeWorld();
  if (files) w.moveMain(files);
  w.branch('a', { 'a.js': '1\n' });
  const { settleMs, ...cfg } = w.cfg(extra);
  const lane = createIntegrationLane({ stateDir: tmp('lane-hold-'), config: { repos: { 'env-a': cfg } }, pollMs: 5, sleep: () => tick(1) });
  lane.start();
  const first = lane.enqueue({ repo: 'env-a', branch: 'a' });
  await until(() => lane.get(first.id).state === 'merged', 20000);
  w.branch('a', { 'a.js': '1\n', 'a2.js': '2\n' });
  const again = lane.enqueue({ repo: 'env-a', branch: 'a' });
  return { lane, id: again.id };
}

for (const [name, files] of [['no workflow at all', null], ['only a manual workflow', { '.github/workflows/mac.yml': 'on:\n  workflow_dispatch:\n' }]]) {
  test(`a re-sent branch is not held: ${name}`, async () => {
    const { lane, id } = await resend(files);
    await until(() => lane.get(id).state === 'merged', 20000);   // well inside the 60 s window
    assert.equal(lane.get(id).settleUntil, null);
    await lane.idle(); lane.stop();
  });
}

test('a re-sent branch is still held where a push to the target starts a run', async () => {
  const { lane, id } = await resend({ '.github/workflows/ci.yml': 'on:\n  push:\n    branches: [main]\n', '.github/workflows/mac.yml': 'on:\n  workflow_dispatch:\n' });
  await tick(1500);
  assert.equal(lane.get(id).state, 'queued');
  assert.ok(lane.get(id).settleUntil);
  lane.stop();
});
