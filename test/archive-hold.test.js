// Owner 2026-12-01: a resumed session that is still archived in the Claude app must not be parked again at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createArchiveHold, GRACE_MS } from '../archive-hold.js';

function make() {
  let t = 1000, disk = '{}';
  const h = createArchiveHold({ read: () => disk, write: (x) => { disk = x; }, now: () => t });
  return { h, tick: (ms) => { t += ms; }, disk: () => disk, again: () => createArchiveHold({ read: () => disk, write: (x) => { disk = x; }, now: () => t }) };
}

test('a session never resumed is not held', () => {
  assert.equal(make().h.blocks('a', 'br1'), false);
});

test('after a resume the same archived bridge is held, in the grace window and after it', () => {
  const m = make();
  m.h.resumed('a');
  assert.equal(m.h.blocks('a', 'br1'), true);
  m.tick(GRACE_MS + 1000);
  assert.equal(m.h.blocks('a', 'br1'), true);
  assert.equal(m.h.blocks('b', 'br1'), false, 'other sessions are untouched');
});

test('a new bridge id ends the hold, so its own archive parks as usual', () => {
  const m = make();
  m.h.resumed('a');
  m.h.blocks('a', 'br1');
  m.tick(GRACE_MS + 1000);
  assert.equal(m.h.blocks('a', 'br2'), false);
  assert.equal(m.h.blocks('a', 'br2'), false, 'the record is gone');
});

test('a bridge that appears inside the grace window is the one held', () => {
  const m = make();
  m.h.resumed('a');
  assert.equal(m.h.blocks('a', ''), true);
  m.tick(5000);
  assert.equal(m.h.blocks('a', 'br9'), true);
  m.tick(GRACE_MS);
  assert.equal(m.h.blocks('a', 'br9'), true);
});

test('the hold survives a restart and old records are pruned', () => {
  const m = make();
  m.h.resumed('a');
  m.h.blocks('a', 'br1');
  m.tick(GRACE_MS + 1000);
  assert.equal(m.again().blocks('a', 'br1'), true);
  m.tick(31 * 86400e3);
  const h2 = m.again();
  h2.prune();
  assert.deepEqual(h2.peek(), {});
});

test('a damaged state file starts empty', () => {
  const h = createArchiveHold({ read: () => '{oops', write: () => {} });
  assert.equal(h.blocks('a', 'x'), false);
});
