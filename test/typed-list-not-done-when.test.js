// A numbered list in a message the owner typed is material, not the session's Done-when list (session vpt-rock3-latency-hevc,
// 2026-12-11). The owner pasted five ideas with "review this ... and see if we can improve"; the goal store read them as five
// Done-when lines, and the closing check sent the finished turn back for a `Verification:` row per idea, every row `pass`.
// Only a written brief (a `Goal:` line or a `Done when:` block) gives the store a list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGoalStore, hasDoneWhen } from '../goal-check.js';
import { closingGap } from '../scripts/closing-guard-hook.js';
import { tmp } from './helpers-tmp.js';

const TYPED = `review this
Suggestions to improve latency or quality. Today a frame takes about 55 ms from capture to screen. Nothing is built:

1. Shrink the jitter buffer from 30 to 10 ms. About 20 ms less.
2. Raise the bitrate from 16 to about 30 Mbit/s. Better quality in fast scenes.
3. Switch from H.264 to H.265. Both boards have the hardware for it.
4. Smooth the keyframe spikes.
5. Stop the desktop effects from processing the video window.
and see if on the player and the streamer we can improve`;

const CLOSING = `The change is merged.

Summary:
The streamer and player run H.265 at 30 Mbit/s: about 46 ms, better picture.
The jitter buffer idea gives nothing; the keyframe and desktop ideas were not built.

Verification:
- Latency on the installed setup: 46 to 47 ms, 60 fps, 0 lost packets.

STATUS: done — the chain runs H.265 at 30 Mbit/s, about 46 ms, merged at 73eb77874ee0 · closing review: leftovers none · unverified none`;

test('a list in a typed message is not stored as the Done-when list', () => {
  const store = createGoalStore({ stateDir: tmp('goals-typed-') });
  const entry = store.capture('s', TYPED, 'dashboard');
  assert.match(entry.goal, /^review this/);
  assert.deepEqual([entry.parts, entry.lines], [[], []]);
  assert.equal(closingGap(CLOSING, entry, TYPED, 's'), null, 'the closing turn is not sent back for a row per idea');
});

test('a written brief still gives its list: a `Done when:` block, or a bare list under a `Goal:` line', () => {
  assert.equal(hasDoneWhen(TYPED), false);
  assert.equal(hasDoneWhen('Fix it\n\n**Done when:**\n1. a\n2. b'), true);
  const store = createGoalStore({ stateDir: tmp('goals-brief-') });
  assert.deepEqual(store.capture('a', 'Fix the tile\n\nDone when:\n1. the tile plays\n2. the test passes', 'dashboard').parts, ['the tile plays', 'the test passes']);
  const brief = store.capture('b', 'Goal: ship the thing\n1. the file is numbered\n2. the links resolve', 'cbsession');
  assert.deepEqual(brief.parts, ['the file is numbered', 'the links resolve']);
  assert.match(closingGap(CLOSING, brief, null, 'b'), /one row per Done-when line/, 'a brief keeps its Verification rows');
});
