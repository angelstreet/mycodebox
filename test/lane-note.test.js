// The lane truth beside a claim that names an integration (2026-12-03, suggestion 1).
// A session that ended on "STATUS: waiting: integration int-…" kept that sentence on the board for ever: the card shows the claim,
// the lane's state was never asked. The board now says next to it whether that request merged, deployed or came back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laneNote, laneDetail, waitLaneOf, laneIsFinal } from '../public/lane-note.js';

const brief = (map) => (id) => map[id] || null;

test('the lane state of the integration a claim names is found in any of the claim texts', () => {
  const map = { 'int-1a23c373eefff0979': { id: 'int-1a23c373eefff0979', state: 'deployed', branch: 'docs/task-71', at: '2026-12-03T14:03:14.113Z' } };
  const l = waitLaneOf(['no integration here', 'STATUS: waiting: integration int-1a23c373eefff0979'], brief(map));
  assert.equal(l.state, 'deployed');
  assert.equal(l.branch, 'docs/task-71');
  assert.equal(waitLaneOf(['nothing named'], brief(map)), null, 'no id: no lane state');
  assert.equal(waitLaneOf(['integration int-1a23c373eefff0979'], brief({})), null, 'an unknown id: no lane state');
});

test('a row that names a finished integration says so beside the claim', () => {
  const st = { waitLane: { id: 'int-1', state: 'deployed', branch: 'feat/x', at: '2026-12-03T14:03:14.113Z' } };
  assert.equal(laneNote(st), ' · deployed at 14:03 UTC');
  assert.equal(laneDetail(st).text, 'int-1: deployed at 14:03 UTC (feat/x)');
  assert.equal(laneDetail(st).label, 'Its integration');
  assert.ok(laneIsFinal(st));
});

test('a claim that is still true gets no note: a queued or running request is no news', () => {
  for (const state of ['queued', 'running']) {
    const st = { waitLane: { id: 'int-2', state } };
    assert.equal(laneNote(st), '', state);
    assert.equal(laneDetail(st), null, state);
    assert.equal(laneIsFinal(st), false, state);
  }
  assert.equal(laneNote({}), '');
  assert.equal(laneNote({ waitLane: { id: 'int-3', state: 'merged' } }), ' · merged');
});

test('a request that came back reads as such, not as a merged one', () => {
  assert.equal(laneNote({ waitLane: { id: 'int-4', state: 'returned' } }), ' · came back');
  assert.equal(laneNote({ waitLane: { id: 'int-5', state: 'returned_after_deploy' } }), ' · came back after the deploy');
  assert.equal(laneNote({ waitLane: { id: 'int-6', state: 'deploy_failed' } }), ' · deploy failed');
});
