import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { aggregate } from '../minimax-meter.js';
import { laneAggregate, laneOf, laneSpend, mergeSessions } from '../usage/lane-spend.js';
import { main, planResetsAt, readOverrides, renderTable, sessionsFor } from '../scripts/lane-spend-report.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const NOW = 1_800_000_000_000, MIN = 60000, H = 3600000;
const row = (o) => ({ agent: 'minimax', label: 'a', session: 'mvs_1', model: 'MiniMax-M3', ts: NOW - MIN, usage: { input: 1000, output: 500, cache_read: 200000 }, ...o });
const OVERRIDES = path.join(import.meta.dirname, '..', 'usage', 'lane-overrides.json');

test('lane rule: one trailing date, and the time right after it, are stripped; the rest is the lane', () => {
  assert.equal(laneOf('rtsp-nightly-20261201-0545'), 'rtsp-nightly');
  assert.equal(laneOf('rtsp-nightly-20261202-0545'), 'rtsp-nightly');
  assert.equal(laneOf('coc-daily-20261202'), 'coc-daily');
  assert.equal(laneOf('task-180-phase-esp32-p4'), 'task-180-phase-esp32-p4');
  assert.equal(laneOf('pause-deploy'), 'pause-deploy');
  assert.equal(laneOf('minimax-usage'), 'minimax-usage');
  assert.equal(laneOf('quota'), 'quota');
  assert.equal(laneOf('managzr-aydit'), 'managzr-aydit');
});

test('a suffix that only looks like a date or a time stays in the label', () => {
  assert.equal(laneOf('foo-20261345'), 'foo-20261345');        // month 13 is not a date
  assert.equal(laneOf('foo-20261201-9999'), 'foo-20261201-9999');  // 99:99 is not a clock
  assert.equal(laneOf('foo-1234'), 'foo-1234');                // a bare time is not a date
  assert.equal(laneOf('rtsp-nightly-20261201-report'), 'rtsp-nightly-20261201-report');  // not trailing
});

test('an exact override wins over the rule, and only for that label', () => {
  assert.equal(laneOf('coc-daily-20261202', { 'coc-daily-20261202': 'coc' }), 'coc');
  assert.equal(laneOf('pause-deploy', { 'pause-deploy': 'manager' }), 'manager');
  assert.equal(laneOf('coc-daily-20261203', { 'coc-daily-20261202': 'coc' }), 'coc-daily');
});

test('the shipped override map is readable and pins what it says', () => {
  const map = readOverrides(OVERRIDES);
  assert.ok(Object.keys(map).length, 'the map ships at least one pin');
  for (const [label, lane] of Object.entries(map)) {
    assert.equal(typeof lane, 'string');
    assert.equal(laneOf(label, map), lane);
  }
  assert.equal(laneOf('cwd', map), map.cwd, 'the pin wins over the rule');
  assert.equal(laneOf('coc-daily-20261202', map), 'coc-daily', 'a pin never moves a label the rule already groups');
  const raw = JSON.parse(readFileSync(OVERRIDES, 'utf8'));
  assert.ok(Object.keys(raw).some((k) => k.startsWith('_')), 'the file carries its own comment');
  assert.equal(Object.keys(readOverrides(path.join(import.meta.dirname, 'nope.json'))).length, 0, 'a missing file is no pin');
});

test('lanes merge the dated sessions of one job', () => {
  const snap = aggregate([
    row({ label: 'rtsp-nightly-20261201-0545' }),
    row({ label: 'rtsp-nightly-20261202-0545' }),
    row({ label: 'coc-daily-20261202' }),
    row({ label: 'quota' }),
  ], { now: NOW, wStart: NOW - 5 * H });
  const spend = laneSpend(snap.sessions);
  assert.deepEqual(spend.window.lanes.map((l) => [l.lane, l.calls]), [['rtsp-nightly', 2], ['coc-daily', 1], ['quota', 1]]);
  assert.deepEqual(spend.window.lanes[0].sessions, ['rtsp-nightly-20261201-0545', 'rtsp-nightly-20261202-0545']);
  assert.equal(spend.window.calls, 4);
  assert.equal(spend.window.lanes[0].newTokens, 3000);
  assert.equal(spend.window.lanes[0].cacheRead, 400000);
  assert.equal(spend.window.lanes[0].totalTokens, 403000);
  assert.equal(spend.window.lanes[0].byModel.m3.calls, 2);
});

test('the share is of the lanes\' own calls and the column sums to 100', () => {
  const of = (rows) => laneSpend(aggregate(rows, { now: NOW, wStart: NOW - 5 * H }).sessions).window;
  const two = of([row({ label: 'a' }), row({ label: 'a' }), row({ label: 'b' })]);
  assert.deepEqual(two.lanes.map((l) => l.share), [66.7, 33.3]);
  const three = of([row({ label: 'a' }), row({ label: 'b' }), row({ label: 'c' })]);
  assert.deepEqual(three.lanes.map((l) => l.share), [33.4, 33.3, 33.3], 'the rounding residual goes to the largest lane');
  for (const v of [two, three]) assert.equal(Math.round(v.lanes.reduce((n, l) => n + l.share, 0) * 10) / 10, 100);
});

test('an empty ledger gives no lane and no share', () => {
  const spend = laneSpend(aggregate([], { now: NOW, wStart: NOW - 5 * H }).sessions);
  assert.deepEqual(spend.window.lanes, []);
  assert.deepEqual(spend.h24.lanes, []);
  assert.equal(spend.window.calls, 0);
  assert.equal(spend.h24.calls, 0);
  assert.equal(laneAggregate([], 'window').calls, 0);
});

test('a window longer than 24 h merges the meter\'s slices, so the dated runs of a job land in one lane', () => {
  const rows = [row({ label: 'rtsp-nightly-20261201-0545', ts: NOW - 30 * H }), row({ label: 'rtsp-nightly-20261202-0545', ts: NOW - 2 * H })];
  const sessions = sessionsFor(rows, NOW, 48);
  const view = laneAggregate(sessions, 'window');
  assert.equal(view.lanes.length, 1);
  assert.equal(view.lanes[0].lane, 'rtsp-nightly');
  assert.equal(view.lanes[0].calls, 2);
  assert.deepEqual(view.lanes[0].sessions, ['rtsp-nightly-20261201-0545', 'rtsp-nightly-20261202-0545']);
  assert.equal(view.calls, 2, 'no call is counted twice');
});

test('merged session rows sum the buckets they came from', () => {
  const one = [{ name: 'a', window: { calls: 2, newTokens: 10, cacheRead: 20, byModel: { m3: { calls: 2, newTokens: 10, cacheRead: 20 } } }, h24: { calls: 2, newTokens: 10, cacheRead: 20 } }];
  const two = [{ name: 'a', window: { calls: 3, newTokens: 1, cacheRead: 2, byModel: { m3: { calls: 3, newTokens: 1, cacheRead: 2 } } }, h24: { calls: 3, newTokens: 1, cacheRead: 2 } }];
  const merged = mergeSessions([one, two]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].window.calls, 5);
  assert.equal(merged[0].window.newTokens, 11);
  assert.equal(merged[0].window.cacheRead, 22);
  assert.equal(merged[0].window.byModel.m3.calls, 5);
  assert.deepEqual(mergeSessions([]), []);
});

test('the report prints the owner\'s columns and the window start', () => {
  const view = { calls: 2, newTokens: 3000, cacheRead: 400000, totalTokens: 403000, lanes: [{ lane: 'rtsp-nightly', sessions: ['rtsp-nightly-20261202-0545'], calls: 2, newTokens: 3000, cacheRead: 400000, totalTokens: 403000, share: 100 }] };
  const out = renderTable(view, { title: 'MiniMax spend by lane — plan window', shareLabel: 'share of the 5 h window' });
  assert.match(out, /\| lane \| sessions \| calls \| new tokens \| cache read \| total \| share of the 5 h window \|/);
  assert.match(out, /rtsp-nightly-20261202-0545/);
  assert.match(out, /400\.0k/);
});

test('the CLI prints a per-lane table from a ledger file', (t) => {
  const dir = makeTmp('lane-spend-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'usage-ledger.jsonl');
  const rows = [row({ label: 'rtsp-nightly-20261201-0545' }), row({ label: 'rtsp-nightly-20261202-0545' }), row({ label: 'coc-daily-20261202' })];
  writeFileSync(file, rows.map((r) => JSON.stringify({ ...r, ts: Date.now() - MIN })).join('\n') + '\n');
  const logged = [], log = console.log;
  console.log = (...a) => logged.push(a.join(' '));
  let code;
  try { code = main(['--ledger', file, '--24h']); } finally { console.log = log; }
  assert.equal(code, 0);
  const out = logged.join('\n');
  assert.match(out, /share of the 24 h window/);
  assert.match(out, /\| rtsp-nightly \| rtsp-nightly-20261201-0545, rtsp-nightly-20261202-0545 \| 2 \|/);
  assert.match(out, /\| coc-daily \| coc-daily-20261202 \| 1 \|/);
});

test('the plan reset is read from the quota mirror, and a missing one is no reset', (t) => {
  const dir = makeTmp('lane-spend-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'minimax-rate-limits.json');
  writeFileSync(file, JSON.stringify({ at: Date.now(), rate_limits: { five_hour: { used_percentage: 23, resets_at: 1796310000 } } }));
  assert.equal(planResetsAt(file), 1796310000);
  assert.equal(planResetsAt(path.join(dir, 'nope.json')), null);
});

test('the CLI merges the dated runs of a job in the tail view', (t) => {
  const dir = makeTmp('lane-spend-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'usage-ledger.jsonl');
  const now = Date.now();
  const rows = [
    row({ label: 'rtsp-nightly-20261201-0545', ts: now - 50 * H }),
    row({ label: 'rtsp-nightly-20261202-0545', ts: now - 26 * H }),
    row({ label: 'coc-daily-20261202', ts: now - 3 * H }),
  ];
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const logged = [], log = console.log;
  console.log = (...a) => logged.push(a.join(' '));
  let code;
  try { code = main(['--ledger', file]); } finally { console.log = log; }
  assert.equal(code, 0);
  const out = logged.join('\n');
  assert.match(out, /the ledger tail, \d{4}-\d\d-\d\d \d\d:\d\dZ → \d{4}-\d\d-\d\d \d\d:\d\dZ/, 'the window start is printed');
  assert.match(out, /\| rtsp-nightly \| rtsp-nightly-20261201-0545, rtsp-nightly-20261202-0545 \| 2 \|/);
  assert.match(out, /\| coc-daily \| coc-daily-20261202 \| 1 \|/);
});

test('an unknown option is refused with the usage', () => {
  const logged = [], log = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  let code;
  try { code = main(['--nope']); } finally { console.error = log; }
  assert.equal(code, 2);
  assert.match(logged.join('\n'), /unknown option "--nope"/);
});
