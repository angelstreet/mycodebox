import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRestartCheck, unitsFor, verdict, FILE_NAME } from '../restart-check.js';

const T0 = Date.parse('2026-11-28T12:00:00Z');

test('unitsFor: ghosty-sessions always, ghosty-usage only for the tailer paths', () => {
  assert.deepEqual(unitsFor(['server.js', 'docs/x.md']), ['ghosty-sessions']);
  assert.deepEqual(unitsFor(['usage/ingest.js']), ['ghosty-sessions', 'ghosty-usage']);
  assert.deepEqual(unitsFor(['scorecard.js']), ['ghosty-sessions', 'ghosty-usage']);
  assert.deepEqual(unitsFor(['public/usage-view.js']), ['ghosty-sessions']);   // not the tailer
  assert.deepEqual(unitsFor(undefined), ['ghosty-sessions']);
});

test('verdict: started after the restart = ok; before = stale; not installed = skipped; failed waiter = not ok', () => {
  assert.equal(verdict({ exitCode: 0, starts: { 'ghosty-sessions': T0 + 5e3 }, restartAt: T0 }).ok, true);
  const stale = verdict({ exitCode: 0, starts: { 'ghosty-sessions': T0 + 5e3, 'ghosty-usage': T0 - 3600e3 }, restartAt: T0 });
  assert.equal(stale.ok, false);
  assert.match(stale.reason, /still on old code: ghosty-usage/);
  const skipped = verdict({ exitCode: 0, starts: { 'ghosty-sessions': T0 + 5e3, 'ghosty-usage': null }, restartAt: T0 });
  assert.equal(skipped.ok, true);
  assert.equal(skipped.units[1].ok, null);
  const failed = verdict({ exitCode: 2, starts: { 'ghosty-sessions': T0 - 10e3 }, restartAt: T0 });
  assert.equal(failed.ok, false);
  assert.match(failed.reason, /safe-restart exited 2; still on old code: ghosty-sessions/);
});

function harness({ reqs, exits = {}, starts = {}, changed = [], now = T0 + 600e3, extra = {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'restart-check-'));
  const items = [], calls = { exit: 0 };
  const rc = createRestartCheck({ stateDir: dir,
    listDeployed: async () => reqs,
    getReq: (id) => reqs.find((r) => r.id === id) || null,
    changedPaths: async () => changed,
    unitStartMs: async (u) => (u in starts ? starts[u] : null),
    readExit: async (f) => { calls.exit++; return f in exits ? exits[f] : null; },
    managerItem: (e) => { items.push(e); },
    now: () => now, log: { log() {}, error() {} }, ...extra });
  return { rc, dir, items, calls, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const sd = (o) => ({ live: '/live', prevSha: 'a'.repeat(40), newSha: 'b'.repeat(40), expectedSha: 'b'.repeat(40), restartAt: new Date(T0).toISOString(), ...o });

test('tick: waits while the waiter runs, then ok once, state saved', async () => {
  const reqs = [{ id: 'int-1', selfDeploy: sd({ restart: 'scheduled', exit: '/r/int-1.exit' }) }];
  const exits = {};
  const h = harness({ reqs, exits, starts: { 'ghosty-sessions': T0 + 30e3 } });
  try {
    assert.deepEqual(await h.rc.tick(), []);                         // no exit file yet: look again next tick
    exits['/r/int-1.exit'] = 0;                                      // the waiter exits
    const out = await h.rc.tick();
    assert.equal(out.length, 1);
    assert.equal(out[0].ok, true);
    assert.equal(h.items.length, 0);
    const saved = JSON.parse(readFileSync(join(h.dir, 'integration', FILE_NAME), 'utf8'));
    assert.equal(saved['int-1'].ok, true);
    assert.deepEqual(await h.rc.tick(), []);                         // checked once
  } finally { h.cleanup(); }
});

test('tick: a stale tailer after a usage/ merge raises ONE high manager item, kept across a restart of the checker', async () => {
  const reqs = [{ id: 'int-2', selfDeploy: sd({ restart: 'scheduled', exit: '/r/int-2.exit' }) }];
  const opts = { reqs, exits: { '/r/int-2.exit': 0 }, changed: ['usage/loops.js'], starts: { 'ghosty-sessions': T0 + 30e3, 'ghosty-usage': T0 - 7200e3 } };
  const h = harness(opts);
  try {
    const out = await h.rc.tick();
    assert.equal(out[0].ok, false);
    assert.equal(h.items.length, 1);
    assert.equal(h.items[0].key, 'integration:int-2:not-live');
    assert.equal(h.items[0].priority, 'high');
    assert.match(h.items[0].title, /merged but not live \(still on old code: ghosty-usage/);
    assert.ok(h.items[0].body.length <= 300);
    await h.rc.tick();
    assert.equal(h.items.length, 1);
    // a new checker on the same state dir (server restarted) does not raise it again
    const again = createRestartCheck({ stateDir: h.dir, listDeployed: async () => reqs, changedPaths: async () => opts.changed,
      unitStartMs: async () => T0 - 7200e3, readExit: async () => 0, managerItem: (e) => h.items.push(e), now: () => T0 + 700e3, log: { log() {}, error() {} } });
    assert.deepEqual(await again.tick(), []);
    assert.equal(h.items.length, 1);
  } finally { h.cleanup(); }
});

test('tick: a coalesced restart reads the waiter request exit; skipped/launch_failed/old/non-self requests are ignored', async () => {
  const reqs = [
    { id: 'int-3', selfDeploy: sd({ restart: 'coalesced', restartWaiter: 'int-w' }) },
    { id: 'int-w', selfDeploy: sd({ restart: 'scheduled', exit: '/r/int-w.exit' }) },
    { id: 'int-4', selfDeploy: sd({ restart: 'skipped' }) },
    { id: 'int-5', selfDeploy: sd({ restart: 'launch_failed', exit: '/r/int-5.exit' }) },
    { id: 'int-6', selfDeploy: sd({ restart: 'scheduled', exit: '/r/int-6.exit', restartAt: new Date(T0 - 30 * 3600e3).toISOString() }) },
    { id: 'int-7' },
  ];
  const h = harness({ reqs, exits: { '/r/int-w.exit': 0, '/r/int-5.exit': 2, '/r/int-6.exit': 0 }, starts: { 'ghosty-sessions': T0 + 30e3 } });
  try {
    const out = await h.rc.tick();
    assert.deepEqual(out.map((o) => o.id).sort(), ['int-3', 'int-w']);
    assert.ok(out.every((o) => o.ok));
  } finally { h.cleanup(); }
});

test('tick: a waiter that exited before this process started is recorded unwatched: no item, not judged live', async () => {
  const reqs = [
    { id: 'int-old', selfDeploy: sd({ restart: 'scheduled', exit: '/r/int-old.exit' }) },
    { id: 'int-new', selfDeploy: sd({ restart: 'scheduled', exit: '/r/int-new.exit', restartAt: new Date(T0 + 10e3).toISOString() }) },
  ];
  const dir = mkdtempSync(join(tmpdir(), 'restart-check-'));
  const items = [], logged = [];
  const startedAt = T0 + 60e3;
  const exits = { '/r/int-old.exit': { code: 0, at: T0 + 30e3 }, '/r/int-new.exit': { code: 0, at: T0 + 90e3 } };
  const rc = createRestartCheck({ stateDir: dir, startedAt, listDeployed: async () => reqs, changedPaths: async () => ['usage/loops.js'],
    // int-old's units are newer than its restart; int-new (merged later) finds both stale
    unitStartMs: async () => T0 + 5e3,
    readExit: async (f) => exits[f] ?? null, managerItem: (e) => items.push(e), now: () => T0 + 600e3,
    log: { log: (...a) => logged.push(a.join(' ')), error() {} } });
  try {
    const out = await rc.tick();
    const old = out.find((o) => o.id === 'int-old'), fresh = out.find((o) => o.id === 'int-new');
    assert.equal(old.ok, null);
    assert.equal(old.unwatched, true);
    assert.equal(fresh.ok, false);                                         // watched: judged, and stale
    assert.deepEqual(items.map((i) => i.key), ['integration:int-new:not-live']);
    assert.ok(!logged.some((l) => l.includes('int-old')));
    const saved = JSON.parse(readFileSync(join(dir, 'integration', FILE_NAME), 'utf8'));
    assert.deepEqual(saved['int-old'], { at: T0 + 600e3, ok: null, unwatched: true });
    assert.deepEqual(await rc.tick(), []);                                 // recorded once
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('tick: a waiter that gave up is retried, no item and judged again; when retrying stops, one item says why', async () => {
  const reqs = [{ id: 'int-r', selfDeploy: sd({ restart: 'scheduled', exit: '/r/int-r.exit' }) }];
  const exits = { '/r/int-r.exit': 1 }, asked = [], items = [];
  let answer = { retried: false, wait: true };
  const dir = mkdtempSync(join(tmpdir(), 'restart-check-'));
  const rc = createRestartCheck({ stateDir: dir, listDeployed: async () => reqs, changedPaths: async () => [], unitStartMs: async () => T0 - 60e3,
    readExit: async (f) => (f in exits ? exits[f] : null), retry: async (id) => { asked.push(id); return answer; },
    managerItem: (e) => { items.push(e); }, now: () => T0 + 600e3, log: { log() {}, error() {} } });
  try {
    assert.deepEqual(await rc.tick(), []);                          // another deploy is running: look again
    answer = { retried: true, attempt: 1 };
    assert.equal((await rc.tick())[0].retried, 1);
    assert.equal(items.length, 0);
    answer = { retried: false, reason: 'gave up after 3 retries' };
    assert.equal((await rc.tick())[0].ok, false);                   // not marked done by the retry: judged again
    assert.equal(items.length, 1);
    assert.match(items[0].title, /safe-restart exited 1.*not retried: gave up after 3 retries/);
    assert.deepEqual(await rc.tick(), []);
    assert.equal(asked.length, 3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('tick: no retry when a later restart already made the units live', async () => {
  const reqs = [{ id: 'int-s', selfDeploy: sd({ restart: 'scheduled', exit: '/r/int-s.exit' }) }];
  let asked = 0;
  const dir = mkdtempSync(join(tmpdir(), 'restart-check-'));
  const rc = createRestartCheck({ stateDir: dir, listDeployed: async () => reqs, changedPaths: async () => [], unitStartMs: async () => T0 + 60e3,
    readExit: async () => 1, retry: async () => { asked++; return { retried: true, attempt: 1 }; }, now: () => T0 + 600e3, log: { log() {}, error() {} } });
  try { await rc.tick(); assert.equal(asked, 0); } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('tick (Harness v2 step 2): restarted but running a commit without the merge = one not-live item; the result goes to onResult', async () => {
  const reqs = [{ id: 'int-1', task: 'T-261129-abcdef', selfDeploy: sd({ restart: 'scheduled', exit: '/r/int-1.exit' }) }];
  const seen = [];
  const h = harness({ reqs, exits: { '/r/int-1.exit': 0 }, starts: { 'ghosty-sessions': T0 + 30e3 },
    extra: { runningCommit: () => 'f'.repeat(40), contains: async () => false, onResult: (r, v) => seen.push([r.id, v.ok, v.live?.contains]) } });
  try {
    const out = await h.rc.tick();
    assert.equal(out[0].ok, false);
    assert.match(out[0].reason, /runs ffffffffffff, which does not contain the merged/);
    assert.equal(h.items.length, 1);
    assert.deepEqual(seen, [['int-1', false, false]]);
  } finally { h.cleanup(); }
});

test('tick: LIVE_CHECK_DRILL added by the merged commit fails this one check on purpose; a deploy that does not touch it passes', async () => {
  for (const [changed, has, ok] of [[['LIVE_CHECK_DRILL', 'server.js'], true, false], [['server.js'], true, true], [['LIVE_CHECK_DRILL'], false, true]]) {
    const reqs = [{ id: 'int-1', task: 'T-261129-abcdef', selfDeploy: sd({ restart: 'scheduled', exit: '/r/int-1.exit' }) }];
    const seen = [];
    const h = harness({ reqs, exits: { '/r/int-1.exit': 0 }, starts: { 'ghosty-sessions': T0 + 30e3 },
      extra: { changedPaths: async () => changed, hasFile: async () => has, onResult: (r, v) => seen.push(v.ok) } });
    try {
      const out = await h.rc.tick();
      assert.equal(out[0].ok, ok, JSON.stringify({ changed, has }));
      if (!ok) { assert.equal(out[0].drill, true); assert.match(out[0].reason, /^drill: LIVE_CHECK_DRILL/); }
      assert.deepEqual(seen, [ok]);
    } finally { h.cleanup(); }
  }
});

test('tick: an unwatched restart with a unit still on old code is one not-live item: no retry, never logged live', async () => {
  const reqs = [{ id: 'int-u', selfDeploy: sd({ restart: 'scheduled', exit: '/r/int-u.exit' }) }];
  const dir = mkdtempSync(join(tmpdir(), 'restart-check-'));
  const items = [], logged = [], results = [];
  let retries = 0;
  const rc = createRestartCheck({ stateDir: dir, startedAt: T0 + 60e3, listDeployed: async () => reqs, changedPaths: async () => ['usage/loops.js'],
    unitStartMs: async (u) => (u === 'ghosty-sessions' ? T0 + 60e3 : T0 - 7200e3),
    readExit: async () => ({ code: 1, at: T0 + 30e3 }), retry: async () => { retries++; return { retried: true, attempt: 1 }; },
    managerItem: (e) => items.push(e), onResult: (r, v) => results.push([r.id, v.ok]), now: () => T0 + 600e3,
    log: { log: (...a) => logged.push(a.join(' ')), error() {} } });
  try {
    const [o] = await rc.tick();
    assert.equal(o.ok, false);
    assert.equal(o.unwatched, true);
    assert.match(o.reason, /^still on old code: ghosty-usage .*not watched/);
    assert.deepEqual(items.map((i) => i.key), ['integration:int-u:not-live']);
    assert.deepEqual(results, [['int-u', false]]);
    assert.equal(retries, 0);
    assert.ok(!logged.some((l) => l.includes('] live ')));
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'integration', FILE_NAME), 'utf8'))['int-u'], { at: T0 + 600e3, ok: false, unwatched: true });
    assert.deepEqual(await rc.tick(), []);
    assert.equal(items.length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
