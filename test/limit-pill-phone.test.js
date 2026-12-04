// Session-limit note at phone width: the card header hides all pills at <=720px, only the limit note shows, in the focused card.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('syncPill marks the pill .limit only for a limit note, never for PAUSED', () => {
  assert.match(app, /pp\.classList\.toggle\('limit', !!t && !pausedOf\(n\)\)/);
});

test('phones: the focused card shows .pp.limit, the left list still hides every .pp', () => {
  assert.match(css, /@media \(max-width: 720px\)\{ \.card-pane \.cell \.h \.pp\.limit:not\(\.hidden\)\{ display:inline-block;/);
  assert.match(css, /\.session-list \.sub \.pp[^{]*\{ display:none !important; \}/);
});
