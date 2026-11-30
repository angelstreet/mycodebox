// The reader's "earlier conversation" button stays clickable while it scrolls (owner 2026-11-28); no "last reply only" there (owner 2026-11-30).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'style.css'), 'utf8');
test('the reader mode switch is sticky at the top of the scrolling reader', () => {
  const rule = css.split('\n').find((l) => l.includes('.rd-more[data-act=more]'));
  assert.ok(rule, 'rule exists');
  assert.match(rule, /position:sticky/);
  assert.match(rule, /top:0/);
});
test('the top switch is for phones only: hidden at every width that shows the one under the composer (owner 2026-11-29)', () => {
  assert.ok(css.includes('@media (min-width: 721px){ .reader .rd-more[data-act=more]{ display:none; } }'));
  assert.ok(css.includes('@media (max-width: 720px){ .dock .dmodel{ display:none; } }'));
});
test('the top of the reader never offers "last reply only"', () => {
  const app = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'), 'utf8');
  assert.doesNotMatch(app, /class="rd-more" data-act="(less|\$\{)/);
  assert.match(app, /const top = full \? '' : '<button class="rd-more" data-act="more">/);
});
