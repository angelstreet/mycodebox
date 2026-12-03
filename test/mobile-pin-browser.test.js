// In a real browser, emulating a touch device: the pin action is on the session row and the tap
// pins the session (test/browser/mobile_pin.py).
// Also depends on public/app.js, public/style.css, public/index.html and test/browser/fixture_server.py.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noBrowser, runBrowser } from './helpers/browser-python.js';

test('the pin action is on the row on a phone, and the tap pins the session', { skip: noBrowser() }, async () => {
  const r = await runBrowser('mobile_pin.py');
  assert.equal(r.code, 0, r.out);
});
