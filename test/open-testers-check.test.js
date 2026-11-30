// The daily open-tester check (2026-11-30, suggestions 3 and 4): every open tester-* with why it is open; overdue or unclosable = finding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { explain, render } from '../scripts/open-testers-check.js';

const H = 3600e3, now = Date.parse('2026-11-30T20:00:00Z'), at = (ms) => new Date(now - ms).toISOString();

test('a started run with no verdict is still testing, not unclosable (suggestion 4)', () => {
  const r = explain({ now, open: ['tester-a'], rows: [{ kind: 'run', tester: 'tester-a', request: 'int-1', started: true, at: at(H) }] });
  assert.match(r.results[0].why, /still testing int-1/); assert.equal(r.findings.length, 0);
});

test('no verdict, no run, no goal: a finding; tester-close and non-testers are skipped', () => {
  const r = explain({ now, open: ['tester-b', 'tester-close', 'dev-1'] });
  assert.deepEqual(r.results.map((x) => x.name), ['tester-b']);
  assert.equal(r.findings[0].key, 'open-tester:tester-b'); assert.match(r.findings[0].title, /nothing would close it/);
});

test('a verdict past its 1 h fallback is overdue; one inside it is fine; unanswered suggestions say so', () => {
  const rows = [{ kind: 'verdict', by: 'tester-c', verdict: 'pass', at: at(2 * H) }, { kind: 'verdict', by: 'tester-d', verdict: 'pass', at: at(10 * 60e3) },
    { kind: 'verdict', by: 'tester-e', verdict: 'pass', at: at(3 * H) }];
  const r = explain({ now, open: ['tester-c', 'tester-d', 'tester-e'], rows, sugg: { 'tester-e': { items: [{ n: 1 }] } } });
  const by = Object.fromEntries(r.results.map((x) => [x.name, x]));
  assert.equal(by['tester-c'].status, 'overdue'); assert.equal(by['tester-d'].status, 'ok'); assert.match(by['tester-e'].why, /suggestions 1 unanswered/);
  assert.deepEqual(r.findings.map((f) => f.key), ['open-tester:tester-c']);
  assert.match(render(r).summary, /1 of 3/);
});

test('a silent run past 6 h is overdue for its close', () => {
  const r = explain({ now, open: ['tester-f'], rows: [{ kind: 'run', tester: 'tester-f', request: 'int-2', started: true, at: at(7 * H) }] });
  assert.equal(r.results[0].status, 'overdue');
});

test('a start only begun (starting, cut) and started by hand counts as still testing', () => {
  const r = explain({ now, open: ['tester-g'], rows: [{ kind: 'run', tester: 'tester-g', request: 'int-3', mode: 'live', started: false, starting: true, at: at(H) }] });
  assert.match(r.results[0].why, /still testing int-3/); assert.equal(r.findings.length, 0);
});
