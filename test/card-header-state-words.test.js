// A card header says "needs you" / "AI review" (was "needs manager" until 2026-12-06) / "needs starter" in words, not with a dot (owner 2026-11-29 / 30).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

test('the three waiting states have their words, and the card header shows them instead of the dot', () => {
  assert.match(app, /const CARD_WORDS = \{ waiting: 'needs you', manager: 'AI review', starter: 'needs starter' \};/);
  for (const s of ['waiting', 'manager', 'starter']) {
    assert.ok(css.includes(`.cell .h .state.${s} .dot`), s);
    assert.ok(css.includes(`.cell .h .state.${s} .ny`), s);
  }
});
