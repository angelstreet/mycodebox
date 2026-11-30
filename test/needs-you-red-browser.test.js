// In a real browser with public/ as it is: the list dot is red for a manager-started paid-choice stop and an owner-started needs-owner
// stop, teal for a technical manager-owned one, green while running, on desktop and phone; a tab reloads onto a new build
// (test/browser/needs_you_red.py). Also depends on app.js, ask-model.js, state.js, build-reload.js and scripts/live_check.py.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noBrowser, runBrowser } from './helpers/browser-python.js';

test('needs you is red in the browser, and an open tab reloads onto a deploy', { skip: noBrowser() }, async () => {
  const r = await runBrowser('needs_you_red.py');
  assert.equal(r.code, 0, r.out);
});
