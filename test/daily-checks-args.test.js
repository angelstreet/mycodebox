// A mistyped or help call of the daily checks runs nothing (2026-11-30: `--help` started a real run).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, run } from '../scripts/daily-checks.js';
import { tmp } from './helpers-tmp.js';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'daily-checks.js');

test('--help prints the usage and exits 0, an unknown option or a missing value exits 2; no check runs, nothing is written', () => {
  const home = tmp('daily-args-');
  const state = join(home, '.local/state/ghosty'), ran = join(home, 'ran');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'daily-checks.json'), JSON.stringify({ checks: [{ id: 'x', command: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(ran)}, '1')`] }] }));
  for (const [argv, code] of [[['--help'], 0], [['-h'], 0], [['--dry-run', '--help'], 0], [['--hepl'], 2], [['--help', '--verbose'], 2], [['x'], 2], [['--only'], 2], [['--only', '--dry-run'], 2]]) {
    const r = spawnSync(process.execPath, [script, ...argv], { encoding: 'utf8', timeout: 20000, env: { ...process.env, HOME: home } });
    assert.equal(r.status, code, `${argv}: ${r.stderr}`);
    assert.match(code ? r.stderr : r.stdout, /usage: node scripts\/daily-checks\.js/);
  }
  assert.equal(existsSync(ran), false);
  assert.equal(existsSync(join(state, 'daily-reports')), false);
  assert.equal(existsSync(join(state, 'daily-checks-state.json')), false);
});

test('parseArgs keeps the two real options; run() refuses what the command line refuses', async () => {
  assert.deepEqual(parseArgs([]), { dryRun: false, only: null, help: false });
  assert.deepEqual(parseArgs(['--only', 'late', '--dry-run']), { dryRun: true, only: 'late', help: false });
  await assert.rejects(run({ home: tmp('daily-args-'), argv: ['--nope'], out: () => {} }), /unknown option --nope/);
});
