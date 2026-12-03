// scripts/manager-wake-stats (suggestion 5, 2026-12-03): one measurement of the manager's wakes, the same for every thin-wake slice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmp } from './helpers-tmp.js';

const BIN = resolve('scripts/manager-wake-stats');
const wake = (start, usd, ctxMax, trigger = 'task_done', extra = {}) => JSON.stringify({ start, usd, ctxMax, trigger, calls: 3, tokens: { input: 10, output: 990, cache_read: 99000, cache_write: 0 }, ...extra });

test('manager-wake-stats: window, cost, context and triggers from a temp state dir', () => {
  const dir = tmp('wake-stats-');
  writeFileSync(join(dir, 'manager-wakes.jsonl'), [
    wake('2026-12-01T10:00:00.000Z', 9, 200000),   // before the window
    wake('2026-12-02T10:00:00.000Z', 0.1, 100000),
    wake('2026-12-02T11:00:00.000Z', 0.3, 120000, 'owner', { nothing: true }),
    wake('2026-12-02T12:00:00.000Z', 0.2, 110000),
    '{"torn',
  ].join('\n') + '\n');
  const r = spawnSync(process.execPath, [BIN, '--since', '2026-12-02T00:00:00Z', '--until', '2026-12-03T00:00:00Z', '--json'], { env: { ...process.env, GHOSTY_STATE_DIR: dir }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const s = JSON.parse(r.stdout);
  assert.equal(s.wakes, 3);
  assert.equal(s.nothing, 1);
  assert.deepEqual(s.usd, { total: 0.6, mean: 0.2, median: 0.2 });
  assert.deepEqual(s.ctx, { p50: 110000, p90: 120000, max: 120000 });
  assert.equal(s.tokensPerWake.p50, 100000);
  assert.deepEqual(s.byTrigger, { task_done: { wakes: 2, usd: 0.3 }, owner: { wakes: 1, usd: 0.3 } });
  const text = spawnSync(process.execPath, [BIN, '--since', '2026-12-02'], { env: { ...process.env, GHOSTY_STATE_DIR: dir }, encoding: 'utf8' });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /wakes 3 \(1 did nothing\)/);
  assert.equal(spawnSync(process.execPath, [BIN, '--since', 'yesterday-ish'], { env: { ...process.env, GHOSTY_STATE_DIR: dir } }).status, 2);
});

test('manager-wake-stats: no log file is zero wakes, not an error', () => {
  const r = spawnSync(process.execPath, [BIN, '--json'], { env: { ...process.env, GHOSTY_STATE_DIR: tmp('wake-stats-empty-') }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).wakes, 0);
});
