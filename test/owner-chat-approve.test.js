import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isApproval, pickHeld, approveFromChat } from '../owner-chat-approve.js';

test('isApproval: short approvals only', () => {
  for (const t of ['I approve', 'approve', 'approved', 'i aprove do it', 'yes, approve', 'go ahead', 'Approved, do it']) assert.equal(isApproval(t), true, t);
  for (const t of ['if i approve in chat it should be approved', 'do not approve', 'approve?', 'no', 'why approve this', '', 'yes', 'I approve '.repeat(10)]) assert.equal(isApproval(t), false, t);
});

const sha = 'a'.repeat(40);
const held = (id, session, extra = {}) => ({ id, session, branch: `b-${id}`, branchSha: sha, ownerApprovable: true, ...extra });

test('pickHeld: own request, a started session, none, several', () => {
  const starterOf = (n) => ({ child: 'parent' })[n] || null;
  assert.equal(pickHeld([held('i1', 'parent')], 'parent', starterOf).request.id, 'i1');
  assert.equal(pickHeld([held('i2', 'child')], 'parent', starterOf).request.id, 'i2');
  assert.equal(pickHeld([held('i3', 'other')], 'parent', starterOf).request, undefined);
  assert.match(pickHeld([held('i4', 'parent'), held('i5', 'child')], 'parent', starterOf).reason, /2 requests/);
  assert.equal(pickHeld([{ ...held('i6', 'parent'), ownerApprovable: false }], 'parent', starterOf).request, undefined);
});

test('approveFromChat: calls ownerApprove with the held sha; ignores non-approvals', async () => {
  const calls = [];
  const lane = { list: () => [held('i7', 'child')], ownerApprove: async (id, o) => { calls.push([id, o]); return { id: 'q1' }; } };
  const log = { log() {} };
  assert.equal(await approveFromChat({ text: 'what is this', session: 'parent', lane, starterOf: () => 'parent', log }), null);
  const out = await approveFromChat({ text: 'I approve', session: 'parent', lane, starterOf: () => 'parent', log });
  assert.deepEqual(out, { approved: 'i7', queued: 'q1' });
  assert.equal(calls[0][0], 'i7'); assert.equal(calls[0][1].sha, sha); assert.match(calls[0][1].identity, /^dashboard-chat:parent$/);
  const none = await approveFromChat({ text: 'approve', session: 'x', lane, starterOf: () => null, log });
  assert.match(none.reason, /no request/); assert.equal(calls.length, 1);
});
