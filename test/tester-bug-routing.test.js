// A tester never gets its own filed bug back: it goes through the bug drain to another session, else to the manager. Temp state only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createFoundBugs, sendBackOf, sweepGroups, followUpLapsed } from '../found-bugs.js';
import { cannotStart, plan, skipReason, tick } from '../scripts/bug-drain-tick.js';
import { doneWithOpenMessage } from '../status-honesty.js';
import { testerBrief } from '../tester-worker.js';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const bug = (o = {}) => ({ id: 'bug-00000001', at: new Date(NOW - 5000).toISOString(), session: 'tester-abc', title: 'endpoint returns 500', endpoint: 'GET /api/x', repro: 'curl the endpoint twice in a row', error: 'HTTP 500 internal', blocking: false, why: 'other-area', state: 'open', ...o });

test('no send-back, sweep or fixing-now follow-up asks a tester; another filer still gets them', async () => {
  const dev = bug({ id: 'bug-00000002', session: 'dev-abc' });
  assert.equal(sendBackOf(bug()), false);
  assert.equal(sendBackOf(bug({ why: 'large', reason: 'would take hours' })), false);
  assert.equal(sendBackOf(dev), true);
  assert.deepEqual(sweepGroups([bug(), dev], ['tester-abc', 'dev-abc']).map((g) => g.session), ['dev-abc']);
  const woken = [], lapsed = bug({ why: 'fixing-now', at: new Date(NOW - 9 * 3600e3).toISOString() });
  await followUpLapsed({ list: async () => [lapsed], followedUp: async () => {} }, { live: ['tester-abc'], now: NOW, wake: (w) => woken.push(w) });
  assert.deepEqual(woken, []);
});

test('the store tells the caller a tester filed it', async () => {
  const store = createFoundBugs({ stateDir: mkdtempSync(path.join(tmpdir(), 'ghosty-tbr-')) });
  assert.equal((await store.add({ session: 'tester-abc', title: 'one thing broke' })).tester, true);
  assert.equal((await store.add({ session: 'tester-abc', title: 'one thing broke' })).tester, true);
  assert.equal((await store.add({ session: 'dev-abc', title: 'one thing broke' })).tester, undefined);
});

test('the drain holds nothing for a live tester', () => {
  const live = new Set(['tester-abc', 'dev-abc']), at = { live, now: NOW };
  assert.equal(skipReason(bug(), at), '');
  assert.equal(skipReason(bug({ why: 'fixing-now', claim: { by: 'tester-abc', at: new Date(NOW).toISOString() } }), at), '');
  assert.match(skipReason(bug({ session: 'dev-abc' }), at), /filed by a live session/);
  assert.match(skipReason(bug({ claim: { by: 'dev-abc', at: new Date(NOW).toISOString() } }), at), /claimed by dev-abc/);
  const p = plan({ bugs: [bug()], live, quota: { plans: [{ plan: 'minimax', windows: [{ name: '5h', usedPercent: 10 }] }] }, diskPct: 50, now: NOW });
  assert.deepEqual(p.start.map((s) => s.bug.id), ['bug-00000001']);
});

test('the run for that filing reaches the manager when no worker starts, unless someone else has it; a scheduled tick adds nothing', () => {
  const p = { start: [], skipped: [] }, startedIds = new Set(), id = 'bug-00000001';
  assert.equal(cannotStart({ considered: [bug()], p, startedIds, only: id }).length, 1);
  assert.equal(cannotStart({ considered: [bug()], p, startedIds }).length, 0);
  assert.equal(cannotStart({ considered: [bug({ session: 'dev-abc' })], p, startedIds, only: id }).length, 0);
  assert.equal(cannotStart({ considered: [bug({ claim: { by: 'dev-abc' } })], p, startedIds, only: id }).length, 0);
  assert.equal(cannotStart({ considered: [bug()], p, startedIds: new Set([id]), only: id }).length, 0);
});

test('a dry tick for a tester filing writes one manager line that says not to hand it back', async () => {
  const stateDir = mkdtempSync(path.join(tmpdir(), 'ghosty-tbr-'));
  const fetchJson = async (_u, p) => (p.startsWith('/api/bugs') ? { bugs: [bug()] } : p === '/api/sessions' ? { sessions: [{ name: 'tester-abc' }] } : { plans: [] });
  const r = await tick({ only: 'bug-00000001', url: '', stateDir, mode: 'dry', now: NOW, diskPct: 50, reachable: () => null, fetchJson });
  assert.deepEqual(r.escalated, ['bug-00000001']);
  const ev = readFileSync(path.join(stateDir, 'manager-events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).find((e) => e.kind === 'bug-drain-cannot');
  assert.equal(ev.priority, 'normal');
  assert.match(ev.title, /filed by a tester/);
  assert.match(ev.body, /give it to another session/);
  assert.doesNotMatch(ev.body, /tell tester-abc/);
});

test('the brief and the open-items push never ask a tester to fix what it filed', () => {
  assert.match(testerBrief({ id: 'int-1', task: 'T-261130-aaaaaa', repo: 'mycodebox', session: 'dev-abc' }, {}), /Never claim, fix or resolve a bug you file/);
  const f = { open: ['leftovers: x'], ids: 1 };
  assert.match(doneWithOpenMessage(f), /found-bug --claim/);
  assert.doesNotMatch(doneWithOpenMessage(f, { tester: true }), /found-bug --claim|--resolve/);
  assert.match(doneWithOpenMessage(f, { tester: true }), /goes to another session/);
});
