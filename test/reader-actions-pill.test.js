// The reader's copy + play-audio row sat under the minimised "N need you" pill when the session side
// panel was open (owner 2026-12-05: the pill covered both buttons at the card's bottom-right). The row
// now steps left by the pill's measured width; the popup measures it so a wider count still clears.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const popup = readFileSync(new URL('../public/ask-popup.js', import.meta.url), 'utf8');

test('the copy + audio row clears the pill in both side-panel states', () => {
  assert.match(css, /body\.has-ask-pill:has\(\.main\.sp-open\) \.reader \.rd-actions,\s*body\.has-ask-pill:has\(\.main\.sp-closed\) \.reader \.rd-actions\{ margin-right:calc\(var\(--ask-pill-w, 0px\) \+ 16px\); \}/);
});

test('with no side panel (phone, narrow window, reader) the copy + audio row goes to the left edge', () => {
  assert.match(css, /body\.has-ask-pill \.main:not\(\.sp-open\):not\(\.sp-closed\) \.reader \.rd-actions\{ justify-content:flex-start; margin-right:0; \}/);
});

test('a phone keeps the copy + audio row left with the pill on and off', () => {
  assert.match(css, /@media \(max-width: 720px\)\{\s*body \.reader \.rd-actions\{ justify-content:flex-start; margin-right:0; \}\s*\}/);
});

test('the pill width is measured, not guessed: it shrinks to 0 while the pill is hidden', () => {
  assert.match(popup, /const syncPillWidth = \(\) => \{/);
  assert.match(popup, /pill\.classList\.contains\('hidden'\) \? 0 : Math\.round\(pill\.getBoundingClientRect\(\)\.width\)/);
  assert.match(popup, /document\.documentElement\.style\.setProperty\('--ask-pill-w', `\$\{w\}px`\)/);
  assert.match(popup, /new ResizeObserver\(\(\) => syncPillWidth\(\)\)\.observe\(pill\)/);
});
