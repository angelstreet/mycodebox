// The model chip's tooltip must survive the status poll that runs while the mouse rests on it (test/browser/model_tip_blink.py).
// Also depends on public/app.js, public/style.css, public/index.html and test/browser/fixture_server.py.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noBrowser, runBrowser } from './helpers/browser-python.js';

test('the model tooltip does not blink under the pointer on every status tick', { skip: noBrowser() }, async () => {
  const r = await runBrowser('model_tip_blink.py');
  assert.equal(r.code, 0, r.out);
});
