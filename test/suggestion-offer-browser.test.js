// In a real browser with public/ as it is: the improvement suggestions a session offers travel with the ask, in the answer popup and in
// the Needs you list (owner 2026-12-04). Also depends on app.js, ask-popup.js, needs-detail.js, state.js, style.css and
// scripts/live_check.py.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noBrowser, runBrowser } from './helpers/browser-python.js';

test('the owner sees every suggestion where the ask is, in the browser', { skip: noBrowser() }, async () => {
  const r = await runBrowser('suggestion_offer.py');
  assert.equal(r.code, 0, r.out);
});
