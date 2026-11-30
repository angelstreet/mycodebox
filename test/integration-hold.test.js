// The 60 s hold on a re-sent branch stays only where it can save a CI run; settleMs 0 removes it for a repo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationLane, pushStartsRun } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';
import { extraRuns } from '../scripts/hold-extra-runs.js';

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

// VirtualPyTest (owner yes 2026-11-30): its workflow starts on a push, and settleMs 0 removes the hold all the same.
test('settleMs 0: no hold on a first send or a re-send, even where a push to the target starts a run', async () => {
  const w = makeWorld();
  w.moveMain({ '.github/workflows/ci.yml': 'on:\n  push:\n    branches: [main]\n' });
  w.branch('a', { 'a.js': '1\n' });
  const lane = createIntegrationLane({ stateDir: tmp('lane-hold-'), config: { repos: { 'env-a': w.cfg({ settleMs: 0 }) } }, settleQuietMs: 0, pollMs: 5, sleep: () => tick(1) });
  lane.start();
  for (const files of [{ 'a.js': '1\n' }, { 'a.js': '1\n', 'a2.js': '2\n' }]) {
    w.branch('a', files);
    const { id } = lane.enqueue({ repo: 'env-a', branch: 'a' });
    assert.equal(lane.get(id).settleUntil ?? null, null);
    await until(() => lane.get(id).state === 'merged', 20000);   // well inside the 60 s window
  }
  await lane.idle(); lane.stop();
});

test('extraRuns: only a send under 60 s after a request that had already started counts', () => {
  const t = (s) => new Date(Date.parse('2026-11-30T00:00:00Z') + s * 1000).toISOString();
  const r = (id, sent, started, extra = {}) => ({ id, repo: 'virtualpytest', branch: 'b', target: 'main', createdAt: t(sent), startedAt: started == null ? null : t(started), pushed: true, ...extra });
  const out = extraRuns([
    r('first', 0, 1), r('resend', 30, 200),                                    // extra: the first had started
    r('queued', 1000, 1100, { branch: 'c' }), r('late', 1200, 1201, { branch: 'c' }),   // 200 s apart: the hold had ended
    r('waiting', 2000, 2090, { branch: 'd' }), r('before-start', 2030, 2100, { branch: 'd' }),   // the first was still queued
    r('returned', 3000, 3001, { branch: 'e', pushed: false }), r('fix', 3040, 3041, { branch: 'e' }),
    r('other-repo', 40, 41, { repo: 'mycodebox' }), r('old', -90000, -89999),
  ]);
  assert.deepEqual(out.list.map((x) => [x.id, x.pushed]), [['resend', true], ['fix', false]]);
  assert.deepEqual([out.requests, out.extra, out.extraPushes], [8, 2, 1]);
});
