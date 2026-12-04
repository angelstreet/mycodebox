// suggestion 1 (owner 2026-12-04): markdown lists lost their numbers and their bullets, because the renderer wrote the
// lines of a list as bare <li> elements. A list is a list element again, so the markers are back on every page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMd } from '../public/md.js';

test('a numbered list is an ordered list: the numbers show again', () => {
  const html = renderMd('1. add a unit test\n2. rework the view');
  assert.match(html, /^<ol><li class="mdli d0 num">add a unit test<\/li><li class="mdli d0 num">rework the view<\/li><\/ol>$/);
});

test('a bullet list is an unordered list: the bullets show again', () => {
  const html = renderMd('- a bullet\n- another bullet');
  assert.match(html, /^<ul><li class="mdli d0">a bullet<\/li><li class="mdli d0">another bullet<\/li><\/ul>$/);
});

test('a list that mixes ordered and unordered lines is two lists', () => {
  const html = renderMd('1. first\n2. second\n- a bullet');
  assert.match(html, /^<ol>.*<\/ol><ul><li class="mdli d0">a bullet<\/li><\/ul>$/, html);
  assert.equal((html.match(/<li /g) || []).length, 3);
});

test('two lists separated by a paragraph stay two lists', () => {
  const html = renderMd('- one\n\n- two');
  assert.equal((html.match(/<ul>/g) || []).length, 2);
  assert.equal((html.match(/<li /g) || []).length, 2);
});

test('the text of an item is still escaped and still rendered', () => {
  const html = renderMd('1. **bold** and <script>');
  assert.match(html, /<li class="mdli d0 num"><b>bold<\/b> and &lt;script&gt;<\/li>/);
  assert.doesNotMatch(html, /<script>/);
});

test('a line of a list that continues on the next indented line stays one item', () => {
  const html = renderMd('1. first item\n   and its second line');
  assert.equal((html.match(/<li /g) || []).length, 1);
  assert.match(html, /first item and its second line/);
});

test('a sub-item is nested inside its parent item, with its own list', () => {
  const html = renderMd('- parent\n  - child a\n  - child b\n- next');
  assert.equal(html, '<ul><li class="mdli d0">parent<ul><li class="mdli d1">child a</li><li class="mdli d1">child b</li></ul></li><li class="mdli d0">next</li></ul>');
});

test('nesting two levels deep and back closes every list, ordered under bullet too', () => {
  const html = renderMd('1. a\n   - b\n      1. c\n2. d');
  assert.equal(html, '<ol><li class="mdli d0 num">a<ul><li class="mdli d1">b<ol><li class="mdli d3 num">c</li></ol></li></ul></li><li class="mdli d0 num">d</li></ol>');
});
