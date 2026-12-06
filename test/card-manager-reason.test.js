// The card shows no "Not for you (AI review)" line under its header (owner 2026-12-06: "remove it"; no manager runs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

test('the card has no AI-review reason line', () => {
  assert.ok(!app.includes('mwhy') && !app.includes('syncManagerWhy'));
  assert.ok(!css.includes('mwhy'));
  assert.ok(!app.includes('Not for you (AI review)'));
});
