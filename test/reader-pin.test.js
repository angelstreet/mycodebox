// Reader pinned prompt (owner 2026-12-05): the first sentence of my prompt stays visible at the top of the reader while its reply scrolls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { firstSentenceOf, pinnedIndexOf, PIN_MAX } from '../public/reader-pin.js';

test('first sentence, one line, capped', () => {
  assert.equal(firstSentenceOf('in reader mode i want my prompt visible. here is the example'), 'in reader mode i want my prompt visible.');
  assert.equal(firstSentenceOf('ok'), 'ok');
  assert.equal(firstSentenceOf('line one\nline two? more'), 'line one line two?');
  assert.equal(firstSentenceOf('see v1.2 notes and fix'), 'see v1.2 notes and fix');
  const long = firstSentenceOf('x'.repeat(300));
  assert.equal(long.length, PIN_MAX); assert.ok(long.endsWith('…'));
  assert.equal(firstSentenceOf('  '), '');
});

test('pins the last prompt fully above the top, none while it is on screen', () => {
  const boxes = [{ top: 0, bottom: 40 }, { top: 500, bottom: 540 }, { top: 1200, bottom: 1240 }];
  assert.equal(pinnedIndexOf(boxes, 0), -1);      // at the top: nothing above
  assert.equal(pinnedIndexOf(boxes, 20), -1);     // the prompt is still partly on screen
  assert.equal(pinnedIndexOf(boxes, 100), 0);     // reading the first reply
  assert.equal(pinnedIndexOf(boxes, 520), -1);    // second prompt on screen
  assert.equal(pinnedIndexOf(boxes, 800), 1);     // reading the second reply
  assert.equal(pinnedIndexOf(boxes, 5000), 2);
  assert.equal(pinnedIndexOf([], 300), -1);
});

test('app.js wires the bar beside the reader and the shell cache serves the module', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /<div class="reader"><\/div>\s*<button class="rd-pin" hidden/);
  assert.match(app, /schedulePin\(cell\); if \(el\.scrollTop < 300/);
  assert.match(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), /'\/reader-pin\.js'/);
  assert.match(readFileSync(new URL('../public/style.css', import.meta.url), 'utf8'), /\.cell\.rd-on \.rd-pin:not\(\[hidden\]\)/);
});
