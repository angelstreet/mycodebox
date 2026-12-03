// scripts/manager-accounts-used-up.js: prints 1 only when every configured Claude account is used up (48 h wake audit 2026-12-03).
// The watchdog reads it to stop nudging a manager that cannot take a turn until a reset. Temp state dir; no real account touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeTmp } from '../scripts/tmp-mark.js';

const run = (dir) => execFileSync(process.execPath, ['scripts/manager-accounts-used-up.js'], { env: { HOME: dir, GHOSTY_STATE_DIR: dir }, encoding: 'utf8' }).trim();
const two = (dir, marks) => {
  mkdirSync(join(dir, 'team1'));
  writeFileSync(join(dir, 'team1', '.credentials.json'), '{}');
  writeFileSync(join(dir, 'claude-accounts.json'), JSON.stringify({ active: 'default', accounts: [{ id: 'default' }, { id: 'team1', configDir: join(dir, 'team1') }], marks }));
};

test('no account file: 0 (nothing is used up)', (t) => {
  const dir = makeTmp('mgr-usedup-'); t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(run(dir), '0');
});

test('every account marked to its reset: 1', (t) => {
  const dir = makeTmp('mgr-usedup-'); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const until = Date.now() + 3600e3;
  two(dir, { default: { until, reason: 'weekly' }, team1: { until, reason: 'weekly' } });
  assert.equal(run(dir), '1');
});

test('one account still free: 0', (t) => {
  const dir = makeTmp('mgr-usedup-'); t.after(() => rmSync(dir, { recursive: true, force: true }));
  two(dir, { default: { until: Date.now() + 3600e3, reason: 'weekly' } });
  assert.equal(run(dir), '0');
});
