// In a real browser, with public/app.js, public/style.css and public/index.html as they are: the NEEDS YOU strip is hidden with nothing
// open and on screen with only suggestions, a manager question or a waiting session (test/browser/needs_you_visibility.py).
// Also depends on parked-view.js, ask-model.js and scripts/live_check.py: the changed-only test run picks a test by the names in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noBrowser, runBrowser } from './helpers/browser-python.js';

test('the Needs you tile: count, idle state and dropdown items, hidden on a phone', { skip: noBrowser() }, async () => {
  const r = await runBrowser('needs_you_visibility.py');
  assert.equal(r.code, 0, r.out);
});
