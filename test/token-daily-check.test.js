import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from '../scripts/token-daily-check.js';
const now = Date.UTC(2026, 11, 2, 12);
const row = (agent, cwd, tokens, ts = now - 3600e3) => ({ agent, cwd, ts, usage: { input: tokens, output: 0 } });
test('flags a MiniMax session over 40% of the day and any mm-manager use', () => {
  const r = summarize([row('minimax', '/x/coc-daily', 30e6), row('minimax', '/x/other', 5e6), row('minimax', '/x/mm-manager', 1e6), row('claude', '/x/a', 9e6)], null, now);
  assert.deepEqual(r.findings.map((f) => f.key), ['minimax-hog', 'mm-manager-active']);
  assert.match(r.report, /coc-daily: 30\.0M/);
});
test('ignores rows outside the window and quiet days', () => {
  const r = summarize([row('minimax', '/x/a', 30e6, now - 48 * 3600e3), row('minimax', '/x/b', 1e6)], null, now);
  assert.equal(r.findings.length, 0);
});
