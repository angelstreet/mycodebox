// The reader showed the turn's Summary / Verification / STATUS block as more prose, with no line between it and the
// reply above (owner 2026-12-05: "can we have a better separator ... to encapsulate that and be readable"). The block
// is now framed: a horizontal rule, then an inset panel with its own headings and a bold STATUS line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { goalStart, repeatedStatus } from '../public/reader-summary.js';

const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('renderReply frames the closing block with a rule and an inset panel', () => {
  assert.match(app, /import \{ spokenSummaryOf, closingKind, goalStart, repeatedStatus \} from '\/reader-summary\.js';/);
  assert.match(app, /<hr class="rd-sep"><div class="rd-close">/);
  assert.match(app, /<div class="rd-close-h">Summary<\/div>/);
  assert.match(app, /<p class="rd-status"><b>/);
});

test('the frame has styles in both reader looks, with a tighter rhythm inside the panel', () => {
  assert.match(css, /\.reader hr\.rd-sep\{[^}]*border-top:1px solid var\(--line-2\)/);
  assert.match(css, /\.reader \.rd-close\{[^}]*border-left:3px solid var\(--accent\)/);
  assert.match(css, /\.reader \.rd-close-h\{[^}]*text-transform:uppercase/);
  assert.match(css, /\.reader \.rd-close-sub\{/);
  assert.match(css, /\.cell\.rd-on \.reader \.rd-close p\{[^}]*margin:0 0 \.55em/);
});

test('only the label is bold, never the text after the colon (owner 2026-12-05)', () => {
  assert.match(css, /\.reader \.rd-status\{ color:#fff; \}/);          // the line itself is not bold
  assert.match(css, /\.reader \.rd-status b\{ font-weight:700; \}/);
  assert.match(app, /<b>\$\{inlineMd\(\(m \? m\[1\] : t\)\.replace\(\/\[\*_\]\/g, ''\)\)\}<\/b>/);
});

test('a Goal right before the closing block opens the frame (owner 2026-12-06)', () => {
  assert.equal(goalStart(['<p>prose</p>', '<p>Goal: compact the head.</p>']), 1);
  assert.equal(goalStart(['<p><strong>Goal:</strong> x</p>', '<p>Done when:</p>', '<p>1. a<br>2. b</p>', '<p>Time box: 20 min</p>']), 0);
  assert.equal(goalStart(['<p>Goal: x</p>', '<details class="rd-tools"></details>']), 2);   // work in between: left where it is
  assert.equal(goalStart(['<p>Goal: x</p>', '<p>Removing the icon.</p>']), 2);
  assert.equal(goalStart(['<p>1. a list with no Goal</p>']), 1);
  assert.match(app, /const at = goalStart\(out\); out\.splice\(at, 0, '<hr class="rd-sep"><div class="rd-close">'\)/);
});

test('a STATUS line repeated inside the frame hides the loose copy (owner 2026-12-06)', () => {
  const s = 'STATUS: done — shipped', box = ['Summary:', '- a', '', s];
  assert.deepEqual([...repeatedStatus([s, '', ...box])], [[0, 1]]);
  assert.deepEqual([...repeatedStatus(['● STATUS: done —', '  shipped', ...box])], [[0, 2]]);   // wrapped by a narrow pane
  assert.equal(repeatedStatus(['STATUS: done — other', ...box]).size, 0);
  assert.equal(repeatedStatus([s, '> and now?', ...box]).size, 0);                              // another response
  assert.equal(repeatedStatus([s, '> Closing check: add Summary', ...box], () => false).size, 1);
  assert.equal(repeatedStatus([...box, s]).size, 0);                                            // the framed copy is never hidden
  assert.match(app, /if \(repeats\.has\(li\)\)/);
});
