// The reader showed the turn's Summary / Verification / STATUS block as more prose, with no line between it and the
// reply above (owner 2026-12-05: "can we have a better separator ... to encapsulate that and be readable"). The block
// is now framed: a horizontal rule, then an inset panel with its own headings and a bold STATUS line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('renderReply frames the closing block with a rule and an inset panel', () => {
  assert.match(app, /import \{ spokenSummaryOf, closingKind \} from '\/reader-summary\.js';/);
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
