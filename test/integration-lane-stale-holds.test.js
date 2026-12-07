// Stale holds (owner 2026-12-07): a held request whose commit reached the target through another branch, or whose branch is
// gone, is closed by the lane; a hold left by the removed cloud gate is read by the AI approver whatever its age.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createIntegrationLane } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { git } from './helpers-git.js';
import { tmp } from './helpers-tmp.js';

const PASS = 'VERDICT: pass\nFLAGS: none\nSUMMARY: fine';
const mk = (w, { stateDir = tmp('lane-stale-'), clock = { t: Date.now() }, ...extra } = {}) => {
  const lane = createIntegrationLane({ stateDir, config: { repos: { 'env-a': w.cfg() } }, notify: () => {}, managerItem: () => {}, journal: () => {},
    now: () => clock.t, log: () => {}, pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)), ...extra });
  lane.start();
  return { lane, clock, stateDir };
};
// a cloud branch on an infra path with the AI chain off: a hold
const held = async (lane, w) => {
  w.branch('infra', { 'scripts/update_core.sh': 'echo\n' });
  const r = await lane.wait(lane.enqueue({ repo: 'env-a', branch: 'infra', external: 'cloud-x' }).id, 30000);
  assert.equal(r.outcome, 'needs_approval', JSON.stringify(r));
  return r.id;
};

test('a held commit that reached the target through another branch closes the hold, however old', async () => {
  const w = makeWorld(); const { lane, clock } = mk(w);
  const id = await held(lane, w);
  await lane.realertApprovals();
  assert.equal(lane.get(id).state, 'returned', 'still waiting: nothing changed');
  git(w.remote, 'update-ref', 'refs/heads/main', git(w.remote, 'rev-parse', 'infra').trim());
  git(w.remote, 'branch', '-D', 'infra');
  clock.t += 40 * 24 * 3600e3;
  await lane.realertApprovals();
  const x = lane.get(id);
  assert.equal(x.state, 'cancelled'); assert.equal(x.outcome, 'superseded'); assert.match(x.reason, /is in main/);
  lane.stop();
});

test('a held request whose branch is deleted closes; one whose branch only moved stays', async () => {
  const w = makeWorld(); const { lane, clock } = mk(w);
  const id = await held(lane, w);
  w.branch('infra', { 'scripts/update_core.sh': 'echo 2\n' });
  await lane.realertApprovals();
  assert.equal(lane.get(id).state, 'returned', 'moved, not landed');
  git(w.remote, 'branch', '-D', 'infra');
  clock.t += 11 * 60e3;
  await lane.realertApprovals();
  assert.equal(lane.get(id).state, 'cancelled'); assert.match(lane.get(id).reason, /is deleted/);
  lane.stop();
});

test('a leftover cloud-gate hold, days old, is read by the AI approver: a refusal stays with the owner', async () => {
  const w = makeWorld(); const first = mk(w);
  const id = await held(first.lane, w);
  first.lane.stop();
  // the record as the removed gate left it: its own reason, no path list, already expired to the owner
  const log = path.join(first.stateDir, 'integration', 'requests.jsonl');
  const rec = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n').filter((l) => l.includes(id)).pop());
  const r = rec.r || rec;
  delete r.infraPaths;
  r.reason = 'needs manager approval: cloud branch (cloud-x); read the diff';
  r.realert = { n: 5, stop: 'expired to owner' };
  fs.appendFileSync(log, `${JSON.stringify(rec)}\n`);
  const calls = [], owner = [];
  const { lane } = mk(w, { stateDir: first.stateDir, clock: { t: Date.now() + 3 * 24 * 3600e3 }, managerAvailable: () => false, ownerItem: (i) => owner.push(i),
    aiApproverSteps: () => [{ name: 'opus', ask: async () => { calls.push(1); return { ok: true, text: PASS.replace('none', 'network (a)') }; } }] });
  await lane.realertApprovals(); await lane.aiIdle();
  assert.equal(calls.length, 1);
  assert.equal(lane.get(id).aiReview.pass, false);
  assert.equal(lane.get(id).state, 'returned');
  assert.equal(owner.length, 1);
  lane.stop();
});
