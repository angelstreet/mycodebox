// scripts/live_check.py, the gate for browser checks on a live dashboard: only reads and the allowed write reach the server
// (test/browser/live_check_gate.py, a real headless browser against test/browser/fixture_server.py).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noBrowser, runBrowser } from './helpers/browser-python.js';

test('live_check blocks every write unless it is allowed', { skip: noBrowser() }, async () => {
  const r = await runBrowser('live_check_gate.py');
  assert.equal(r.code, 0, r.out);
});

test('live_check play() sends a live status change: working, then stopped, fires the needs-you toast', { skip: noBrowser() }, async () => {
  const r = await runBrowser('live_check_play.py');
  assert.equal(r.code, 0, r.out);
});
