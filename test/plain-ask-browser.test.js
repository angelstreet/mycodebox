// In a real browser with public/ as it is: an owner's stop shows in plain words in the answer popup and the Needs you list, on desktop
// and phone, and a manager-only line says on its card that it is not for the owner (test/browser/plain_ask.py).
// Also depends on app.js, ask-popup.js, ask-model.js, state.js, style.css and scripts/live_check.py.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noBrowser, runBrowser } from './helpers/browser-python.js';

test('the owner reads plain words in the browser, and a manager line says it is not for them', { skip: noBrowser() }, async () => {
  const r = await runBrowser('plain_ask.py');
  assert.equal(r.code, 0, r.out);
});
