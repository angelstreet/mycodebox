// A done line with open items whose approved suggestions went to a builder session (owner 2026-12-08: interactive-choice-dialogs
// fell to the owner 5 min after Opus had handed its one unverified item to interactive-choice-dialogs-sug1471).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handOverOpen, openOfDoneTurn } from '../final-accept.js';

const TURN = ['Suggestions:', '1. Once a bot has synced, ask it something with choices to confirm it uses the new format.',
  'STATUS: done — commit dd5ba84e pushed on feat/x, the merge into main happens on this stop ·',
  'closing review: leftovers none · unverified: whether a live Hermes bot uses the block'].join('\n');

test('the open items of a done turn are read from the listing turn, wrapped STATUS line included', () => {
  assert.deepEqual(openOfDoneTurn(TURN), ['unverified: whether a live Hermes bot uses the block']);
});

test('nothing open: a clean done, a turn that is not done, no text', () => {
  assert.deepEqual(openOfDoneTurn('STATUS: done — x · closing review: leftovers none · unverified none'), []);
  assert.deepEqual(openOfDoneTurn('STATUS: needs-owner: pick one · unverified: y'), []);
  assert.deepEqual(openOfDoneTurn(''), []);
});

test('the open items become Done-when lines of the builder and the note names it', () => {
  const h = handOverOpen({ open: ['unverified: whether a live Hermes bot uses the block'], fresh: 'x-sug1471', taken: 1 });
  assert.deepEqual(h.lines, ['unverified - whether a live Hermes bot uses the block (left open by the original session, verify or finish it)']);
  assert.match(h.note, /handed to x-sug1471/);
});

test('no hand-over with nothing open or no builder; at most 5 Done-when lines in all', () => {
  assert.equal(handOverOpen({ open: [], fresh: 'x' }), null);
  assert.equal(handOverOpen({ open: ['a'], fresh: '' }), null);
  assert.equal(handOverOpen({ open: ['a', 'b', 'c'], fresh: 'x', taken: 3 }).lines.length, 2);
  assert.equal(handOverOpen({ open: ['a'], fresh: 'x', taken: 5 }), null);
});
