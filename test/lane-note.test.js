// The lane truth beside a claim that names an integration (2026-12-03, suggestion 1).
// A session that ended on "STATUS: waiting: integration int-…" kept that sentence on the board for ever: the card shows the claim,
// the lane's state was never asked. The board now says next to it whether that request merged, deployed or came back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laneNote, laneDetail, waitLaneOf, ownLaneOf, laneIsFinal, claimAndNote } from '../public/lane-note.js';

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
  const st = { waitLane: { id: 'int-1a23c70000aa0001', state: 'deployed', branch: 'feat/x', at: '2026-12-03T14:03:14.113Z' } };
  assert.equal(laneNote(st, 'STATUS: waiting: integration int-1a23c70000aa0001'), ' · deployed at 14:03 UTC');
  assert.equal(laneDetail(st).text, 'int-1a23c70000aa0001: deployed at 14:03 UTC (feat/x)');
  assert.equal(laneDetail(st).label, 'Its integration');
  assert.ok(laneIsFinal(st));
});

test('a claim that is still true gets no note: a queued or running request is no news', () => {
  for (const state of ['queued', 'running']) {
    const st = { waitLane: { id: 'int-1a23c70000aa0001', state } };
    assert.equal(laneNote(st, 'STATUS: waiting: integration int-1a23c70000aa0002'), '', state);
    assert.equal(laneDetail(st), null, state);
    assert.equal(laneIsFinal(st), false, state);
  }
  assert.equal(laneNote({}, 'anything'), '');
  assert.equal(laneNote({ waitLane: { id: 'int-1a23c70000aa0003', state: 'merged' } }, 'integration int-1a23c70000aa0003'), ' · merged');
});

test('a request that came back reads as such, not as a merged one', () => {
  assert.equal(laneNote({ waitLane: { id: 'int-1a23c70000aa0004', state: 'returned' } }, 'integration int-1a23c70000aa0004'), ' · came back');
  assert.equal(laneNote({ waitLane: { id: 'int-1a23c70000aa0005', state: 'returned_after_deploy' } }, 'integration int-1a23c70000aa0005'), ' · came back after the deploy');
  assert.equal(laneNote({ waitLane: { id: 'int-1a23c70000aa0006', state: 'deploy_failed' } }, 'integration int-1a23c70000aa0006'), ' · deploy failed');
});

// The turn record often has no STATUS line, so the card shows the session's last sentence. The note must survive that path too
// (2026-12-03, the live proof found the note missing there).
test('the note survives the claim that names no request, and says what it is about', () => {
  const st = { waitLane: { id: 'int-1a23c70000aa0007', state: 'deployed', branch: 'feat/y', at: '2026-12-03T14:03:14.113Z' } };
  assert.equal(laneNote(st, '✓ Todo list 7/7 completed'), ' · its integration deployed at 14:03 UTC');
  assert.deepEqual(claimAndNote('✓ Todo list 7/7 completed', st), { claim: '✓ Todo list 7/7 completed', note: ' · its integration deployed at 14:03 UTC' });
  assert.deepEqual(claimAndNote('', st), { claim: '', note: ' · its integration deployed at 14:03 UTC' }, 'an empty claim still gets the note');
});

test('a claim that names another request gets no note: this one is not about that request', () => {
  const st = { waitLane: { id: 'int-1a23c373eefff0979', state: 'merged', at: '2026-12-03T14:03:14.113Z' } };
  assert.equal(laneNote(st, 'STATUS: waiting: integration int-1a23c755eb4947b2f'), '');
  assert.deepEqual(claimAndNote('STATUS: waiting: integration int-1a23c755eb4947b2f', st), { claim: 'STATUS: waiting: integration int-1a23c755eb4947b2f', note: '' });
  assert.equal(laneNote(st, 'STATUS: waiting: integration int-1a23c373eefff0979'), ' · merged at 14:03 UTC');
});

test('the claim is trimmed, so an empty claim shows the note alone', () => {
  const st = { waitLane: { id: 'int-1a23c373eefff0979', state: 'merged', at: '2026-12-03T14:03:14.113Z' } };
  assert.deepEqual(claimAndNote(' ', st), { claim: '', note: ' · its integration merged at 14:03 UTC' });
  assert.deepEqual(claimAndNote('  done  ', st), { claim: 'done', note: ' · its integration merged at 14:03 UTC' });
});

test('a card shows the truth about its own request only', () => {
  const map = {
    'int-1a23c70000aa0001': { id: 'int-1a23c70000aa0001', state: 'deployed', session: 'me' },
    'int-1a23c70000aa0002': { id: 'int-1a23c70000aa0002', state: 'merged', session: 'other' },
    'int-1a23c70000aa0003': { id: 'int-1a23c70000aa0003', state: 'merged', session: 'manager', forSession: 'me' },
  };
  const brief = (id) => map[id] || null;
  assert.equal(ownLaneOf(['waiting for integration int-1a23c70000aa0001'], brief, 'me').state, 'deployed', 'its own request');
  assert.equal(ownLaneOf(['waiting for integration int-1a23c70000aa0003'], brief, 'me').state, 'merged', 'a request made for it');
  assert.equal(ownLaneOf(['the owner pasted integration int-1a23c70000aa0002'], brief, 'me'), null, "another session's request is not this card's business");
  assert.equal(ownLaneOf(['a request of nobody int-1a23c70000aa0004'], brief, 'me'), null, 'an unknown id');
});

test('a text that names a colleague request before its own still finds its own', () => {
  const map = {
    'int-1a23c70000aa0001': { id: 'int-1a23c70000aa0001', state: 'deployed', session: 'me' },
    'int-1a23c70000aa0002': { id: 'int-1a23c70000aa0002', state: 'merged', session: 'other' },
  };
  const brief = (id) => map[id] || null;
  const text = 'the owner pasted integration int-1a23c70000aa0002, and my own is integration int-1a23c70000aa0001';
  assert.equal(waitLaneOf([text], brief).id, 'int-1a23c70000aa0002', 'the first id the lane knows wins');
  assert.equal(ownLaneOf([text], brief, 'me').id, 'int-1a23c70000aa0001', 'the own request is found, not the pasted one');
});
