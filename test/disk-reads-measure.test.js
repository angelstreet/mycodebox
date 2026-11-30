import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { program, parseTrace, summarize, verdict, measure, report, parseArgs } from '../scripts/disk-reads.js';

const trace = (lines = []) => ['Attaching 4 probes...', 'disk-reads-begin', '', ...lines, ''].join('\n');
const A = '0a1b2c3d-1111-2222-3333-444455556666.jsonl';
const B = '9f8e7d6c-1111-2222-3333-444455556666.jsonl';

test('the kernel filter counts regular files only and leaves out pseudo filesystems', () => {
  const p = program(1234, 60);
  assert.match(p, /pid == 1234/);
  assert.match(p, /i_mode & 0xf000\) == 0x8000/);
  for (const magic of ['0x9fa0', '0x62656572', '0x63677270']) assert.ok(p.includes(`$magic != ${magic}`), magic);
  assert.match(p, /interval:s:60/);
});

test('every file counts, not the biggest 30, and conversation files are one group', () => {
  const lines = Array.from({ length: 40 }, (_, i) => `@bytes[state, small-${i}.jsonl]: 1000000`);
  lines.push(`@bytes[proj-a, ${A}]: 5000000`, `@bytes[proj-b, ${B}]: 7000000`, '@bytes[state, odd, name.json]: 8000000');
  const s = summarize(parseTrace(trace(lines)), 120);
  assert.equal(s.bytes, 60_000_000);
  assert.equal(s.mbPerMin, 30);
  assert.equal(s.files, 43);
  assert.deepEqual(s.top.slice(0, 2), [['conversations (*.jsonl)', 12_000_000], ['state/odd, name.json', 8_000_000]]);
});

test('no begin marker is not a quiet window', () => {
  assert.equal(parseTrace('ERROR: could not attach\n'), null);
  assert.equal(parseTrace(''), null);
  assert.equal(parseTrace(trace()).size, 0);
});

test('a window with a restart is flagged, discarded and measured again', async () => {
  const pids = [10, 10, 10, 11, 11, 11];
  const w = await measure({ wanted: 2, seconds: 60, pidOf: () => pids.shift(), trace: () => trace(['@bytes[state, a.jsonl]: 2000000']), load: () => 1 });
  assert.deepEqual(w.map((x) => x.discarded), [null, 'restarted (pid 10 -> 11)', null]);
  assert.match(report(w[1]), /DISCARDED, restarted/);
  assert.equal(verdict(w, 2, 5).result, 'PASS');
});

test('restarts in every window end inconclusive after twice the wanted tries', async () => {
  let pid = 1;
  const w = await measure({ wanted: 2, seconds: 60, pidOf: () => pid++, trace: () => trace(), load: () => 1 });
  assert.equal(w.length, 4);
  assert.deepEqual([verdict(w, 2, 5).result, verdict(w, 2, 5).code], ['INCONCLUSIVE', 2]);
});

test('a stopped process or a failed bpftrace is an error, never zero reads', async () => {
  await assert.rejects(measure({ wanted: 1, seconds: 1, pidOf: () => 0, trace: () => trace() }), /not running/);
  await assert.rejects(measure({ wanted: 1, seconds: 1, pidOf: () => 5, trace: () => 'sudo: a password is required' }), /password is required/);
});

test('one window over the limit fails; a pass needs all of them; no limit only measures', () => {
  const w = (mbPerMin, discarded = null) => ({ mbPerMin, discarded });
  assert.deepEqual([verdict([w(14), w(105), w(20)], 3, 26).result, verdict([w(14), w(105), w(20)], 3, 26).over], ['FAIL', 1]);
  assert.equal(verdict([w(14), w(26), w(20)], 3, 26).result, 'PASS');
  assert.equal(verdict([w(14)], 3, 26).result, 'INCONCLUSIVE');
  assert.equal(verdict([w(105)], 3, 26).result, 'FAIL');
  assert.equal(verdict([w(14), w(900, 'restarted'), w(20)], 2, 26).result, 'PASS');
  const v = verdict([w(4), w(8), w(2), w(6)], 4, null);
  assert.deepEqual([v.result, v.code, v.min, v.median, v.max], ['MEASURED', 0, 2, 5, 8]);
});

test('arguments: bad values and unknown flags are refused (exit 2)', () => {
  assert.equal(parseArgs(['--limit', '26', '--windows', '3']).limit, 26);
  assert.throws(() => parseArgs(['--limit']), /number/);
  assert.throws(() => parseArgs(['--window', '3']), /unknown argument/);
  const r = spawnSync(process.execPath, [resolve('scripts/disk-reads.js'), '--seconds', '0'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /disk-reads: --seconds/);
});
