import test from 'node:test';
import assert from 'node:assert/strict';
import { paneReusable } from '../pane-reuse.js';

const at = 1_000_000_000;               // ms of the last capture (second 1_000_000)
const snap = { depth: 80, cols: 120, rows: 40, alt: false };
const p = (o = {}) => ({ winAct: 999_990, depth: 80, cols: 120, rows: 40, alt: false, ...o });
const meta = { at, winAct: 999_990 };

test('paneReusable: an idle window reuses the last copy', () => {
  assert.equal(paneReusable(meta, snap, p(), at + 2000), true);
});
test('paneReusable: any sign of change captures again', () => {
  assert.equal(paneReusable(meta, snap, p({ winAct: 1_000_001 }), at + 2000), false, 'output since');
  assert.equal(paneReusable({ at, winAct: 1_000_000 }, snap, p({ winAct: 1_000_000 }), at + 2000), false, 'output in the capture second may follow it');
  assert.equal(paneReusable(meta, snap, p(), at + 30_001), false, 'full capture every 30 s');
  assert.equal(paneReusable(meta, snap, p({ cols: 100 }), at + 2000), false, 'resized');
  assert.equal(paneReusable(meta, snap, p({ depth: 300 }), at + 2000), false, 'a card opened: deeper capture');
  assert.equal(paneReusable(meta, snap, p({ alt: true }), at + 2000), false, 'alternate screen');
  assert.equal(paneReusable(null, snap, p(), at + 2000), false, 'never captured');
  assert.equal(paneReusable(meta, null, p(), at + 2000), false, 'no copy');
  assert.equal(paneReusable(meta, snap, p({ winAct: 0 }), at + 2000), false, 'tmux gave no activity');
});

// 2026-11-30 (T-261129-130aa7 reopen): a viewer raised the depth, the text came back the same, so the snapshot kept its old
// depth and the pane was captured on every tick while the viewer stayed open. The depth of the last real capture decides.
test('paneReusable: the depth of the last real capture wins over a snapshot kept at the old depth', () => {
  const deep = 2000;
  assert.equal(paneReusable({ ...meta, depth: deep }, snap, p({ depth: deep }), at + 2000), true);
  assert.equal(paneReusable({ ...meta, depth: deep }, snap, p(), at + 2000), false);   // viewer closed: shallower capture needed
  assert.equal(paneReusable(meta, snap, p({ depth: deep }), at + 2000), false);        // no recorded depth: the snapshot's
});
