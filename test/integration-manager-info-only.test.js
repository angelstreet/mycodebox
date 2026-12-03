// A merged / deployed / marked-landed line is not typed into the manager's own box (owner 2026-12-03, wake noise: 12 of 15 `lane` wakes did nothing).
// A decision (returned, CI red, deploy failed) is still typed; a worker session still gets every line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationNotify, isInfoOnlyForManager } from '../integration-notify.js';
import { isManagerLabel } from '../manager-wakes.js';

function rig() {
  const sent = [];
  const isMgr = isManagerLabel(['mm-manager', 'manager']);
  const notify = createIntegrationNotify({ status: () => ({}), canSend: async () => true, isManager: isMgr, send: async (s, t) => { sent.push([s, t]); }, log: () => {} });
  return { sent, notify };
}
const req = (over) => ({ id: 'int-1', repo: 'r', branch: 'feat/x', target: 'main', sha: 'abcdef1234567890', ...over });

test('merged, deployed and marked landed are not typed into a manager session', async () => {
  const r = rig();
  for (const [i, state] of ['merged', 'deployed'].entries()) await r.notify(req({ id: `int-${i}`, state, session: 'manager' }));
  const landed = await r.notify(req({ id: 'int-9', state: 'deployed', session: 'manager-restart', clearedBy: { files: ['a.test.js'], sha: 'abcdef1234567890' } }));
  assert.deepEqual(r.sent, []);
  assert.match(landed.why, /manager session/);
});

test('a decision for the manager is still typed, and a worker still gets merged', async () => {
  const r = rig();
  await r.notify(req({ id: 'int-2', state: 'merged_ci_red', session: 'manager', reason: 'red' }));
  await r.notify(req({ id: 'int-3', state: 'returned', session: 'mm-manager', reason: 'conflict' }));
  await r.notify(req({ id: 'int-4', state: 'merged', session: 'manager-thin-wake-review' }));
  assert.deepEqual(r.sent.map((x) => x[0]), ['manager', 'mm-manager', 'manager-thin-wake-review']);
  assert.equal(isInfoOnlyForManager('returned'), false);
});
