// Owner 2026-12-06: after the lane merged a session's request, its bare done line is not sent back for Verification rows or a reflection:
// the waiting turn before the lane carried them (scripts/closing-guard-hook.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laneFollowUp } from '../done-check.js';

const BARE = 'STATUS: done — merged · closing review: docs none needed · leftovers none · unverified none · bugs: none';
test('laneFollowUp: a bare done line with a merged request of the session', () => {
  assert.equal(laneFollowUp(BARE, [{ id: 'int-1' }]), true);
  assert.equal(laneFollowUp(BARE, []), false, 'nothing merged: the full checks run');
  assert.equal(laneFollowUp(`Did more work.\n\n${BARE}`, [{ id: 'int-1' }]), false, 'a reply with new work is a closing turn');
  assert.equal(laneFollowUp('STATUS: waiting: integration int-1', [{ id: 'int-1' }]), false);
});
