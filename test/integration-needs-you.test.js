// An integration request waiting for the owner's approval is a "needs you" like a waiting session: filter, answer popup, tile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownerHolds, holdWhy, viewHtml } from '../public/integration-view.js';
import { buildQueue, reconcileQueue, markAnswered } from '../public/ask-model.js';
import { needsModel } from '../public/status-tiles.js';

const sha = 'a'.repeat(40);
const hold = { id: 'int-1', repo: 'mycodebox', branch: 'feat/x', target: 'main', session: 's1', state: 'returned', outcome: 'needs_approval', branchSha: sha, needsOwner: true, ownerApprovable: true,
  aiReview: { steps: [{ name: 'opus', pass: false, ran: true, why: 'flags: unclear', summary: 'Changes the lane' }] } };
const mgrHold = { ...hold, id: 'int-2', branch: 'feat/mgr', needsOwner: undefined };
const superseded = { ...hold, id: 'int-3', branch: 'feat/old', needsOwner: false, ownerApprovable: false };
const running = { id: 'int-4', repo: 'virtualpytest', branch: 'feat/run', state: 'running' };
const all = [hold, mgrHold, superseded, running];

test('ownerHolds: only the requests the owner must settle now', () => {
  assert.deepEqual(ownerHolds(all).map((r) => r.id), ['int-1']);
  assert.deepEqual(ownerHolds([{ ...hold, aiReading: true }]), []);
  assert.equal(holdWhy(hold), 'opus: flags: unclear. Changes the lane');
});

test('the needs-you filter shows those requests and nothing else', () => {
  const html = viewHtml({ requests: all }, { needsOnly: true });
  assert.match(html, /data-iv-approve="int-1"/);
  assert.doesNotMatch(html, /feat\/mgr|feat\/old|feat\/run|nothing running/);
  assert.match(viewHtml({ requests: [running] }, { needsOnly: true }), /Nothing needs you/);
});

test('the answer popup queues one item per held commit; a decision or a new commit replaces it', () => {
  let r = reconcileQueue({ items: [] }, {}, [], 0, [], [hold]);
  assert.equal(r.items[0].lane.id, 'int-1');
  assert.equal(r.added.length, 1);
  const done = markAnswered(r, 'lane:int-1', 0);
  assert.equal(reconcileQueue(done, {}, [], 1000, [], [hold]).items.length, 0);
  assert.equal(reconcileQueue(done, {}, [], 1000, [], [{ ...hold, branchSha: 'b'.repeat(40) }]).items.length, 1);
  assert.equal(reconcileQueue(r, {}, [], 1000, [], []).items.length, 0, 'settled elsewhere: gone at once');
});

test('a session that only asks for the approval of its held request is not asked twice', () => {
  const st = { s1: { state: 'waiting', stall: { id: 'x', question: 'approve feat/x on the dashboard (Integration)? [1 approve / 2 decline]' } }, s2: { state: 'waiting', stall: { id: 'y', question: 'Which colour?' } } };
  const names = (holds) => buildQueue(st, {}, [{ name: 's1' }, { name: 's2' }], [], holds).map((i) => i.name);
  assert.deepEqual(names([hold]), ['lane:int-1', 's2']);
  assert.deepEqual(names([]), ['s1', 's2']);
});

test('the Needs you tile counts them, per project', () => {
  const m = needsModel({ holds: [hold] });
  assert.equal(m.count, 1); assert.equal(m.idle, false);
  assert.match(m.line, /feat\/x/);
  assert.equal(needsModel({ holds: [hold], project: 'virtualpytest' }).count, 0);
});
