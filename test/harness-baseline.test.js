import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dist, baseline, run } from '../scripts/harness-baseline.js';

const NOW = Date.parse('2026-11-29T12:00:00Z');
const at = (min) => new Date(NOW - min * 60e3).toISOString();

test('dist: median and p90 in minutes, empty gives nulls', () => {
  assert.deepEqual(dist([]), { n: 0, median: null, p90: null });
  assert.deepEqual(dist([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), { n: 10, median: 5, p90: 9 });
  assert.deepEqual(dist([NaN, 4]), { n: 1, median: 4, p90: 4 });
});

test('baseline: one repo, window only, scope waits, unknowns named', () => {
  const requests = [
    { repo: 'mycodebox', state: 'deployed', deployScope: null, createdAt: at(60), startedAt: at(58), times: { mergedAt: at(50), deployedAt: at(49) } },
    { repo: 'mycodebox', state: 'returned', deployScope: 'frontend', createdAt: at(30), startedAt: at(20) },
    { repo: 'mycodebox', state: 'deployed', createdAt: at(60 * 24 * 30) },          // outside the window
    { repo: 'virtualpytest', state: 'deployed', createdAt: at(10) },               // other repo
    { repo: 'mycodebox', state: 'queued', deployScope: 'frontend', createdAt: at(40) },  // still waiting: counts until now
  ];
  const bugs = [
    { id: 'b1', at: at(600), title: 't1', session: 's', repo: 'mycodebox' },
    { id: 'b2', at: at(300), title: 't2', session: 's', repo: 'mycodebox' },
    { id: 'b2', resolved: true, state: 'fixed', at: at(240) },
    { id: 'b3', at: at(100), title: 't3', session: 's', repo: 'virtualpytest' },
  ];
  const b = baseline({ repo: 'mycodebox', requests, bugs, asks: [{ at: at(5), question: 'q' }], now: NOW, days: 14 });
  assert.equal(b.lane.requests, 3);
  assert.deepEqual(b.lane.states, { deployed: 1, returned: 1, queued: 1 });
  assert.deepEqual(b.lane.queuedNow, { n: 1, oldestMin: 40 });
  assert.equal(b.lane.requestToMerged.median, 10);
  assert.equal(b.lane.requestToDeployed.median, 11);
  assert.equal(b.lane.queueWaitByScope.none.median, 2);
  assert.deepEqual(b.lane.queueWaitByScope.frontend, { n: 2, median: 10, p90: 40 });
  assert.equal(b.lane.returned, 1);
  assert.equal(b.bugs.openNow, 1);
  assert.equal(b.bugs.fixed, 1);
  assert.equal(b.bugs.filedToFixed.median, 60);
  assert.equal(b.ownerAsks.all, 1);
  assert.ok(b.unknown.some((u) => /background work/.test(u.metric) && u.missing));
});

test('run: writes one dated file under harness-v2 in a temp state dir', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hv2-base-'));
  mkdirSync(join(dir, 'integration'));
  writeFileSync(join(dir, 'integration', 'requests.jsonl'), JSON.stringify({ id: 'i1', repo: 'virtualpytest', state: 'queued', createdAt: at(1) }) + '\n'
    + JSON.stringify({ of: 'i1', set: { state: 'deployed', startedAt: at(0.5) } }) + '\n');
  const { file, baseline: b } = run({ repo: 'virtualpytest', stateDir: dir, now: NOW });
  assert.equal(file, join(dir, 'harness-v2', 'baseline-virtualpytest-2026-11-29.json'));
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).lane.states.deployed, 1);
  assert.equal(b.bugs.openNow, 0);
});
