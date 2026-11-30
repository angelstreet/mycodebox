import test from 'node:test';
import assert from 'node:assert/strict';
import { createLagMonitor, threadTimes } from '../event-loop-lag.js';

function clock() { let t = 1_700_000_000_000; return { now: () => t, set: (v) => { t = v; }, adv: (ms) => { t += ms; } }; }

test('an on-time timer records nothing; a late one records its lag with a timestamp', () => {
  const c = clock(); const m = createLagMonitor({ now: c.now });
  c.adv(100); m.tick(); c.adv(103); m.tick();
  assert.deepEqual(m.snapshot().worst, []);
  c.adv(100 + 800); m.tick();
  const s = m.snapshot();
  assert.equal(s.stalls, 1); assert.equal(s.worst[0].lagMs, 800); assert.match(s.worst[0].at, /^2023-11-1\d/);
});
test('only lags of the spike threshold or more reach the journal callback; a callback error is swallowed', () => {
  const c = clock(); const seen = [];
  const m = createLagMonitor({ now: c.now, spikeMs: 500, onSpike: (r) => { seen.push(r.lagMs); throw new Error('disk full'); } });
  c.adv(100 + 200); m.tick(); c.adv(100 + 500); m.tick(); c.adv(100 + 15000); m.tick();
  assert.deepEqual(seen, [500, 15000]);
  assert.equal(m.snapshot().stalls, 3);
});
test('the list keeps only the worst N, biggest first', () => {
  const c = clock(); const m = createLagMonitor({ now: c.now, keep: 3 });
  for (const lag of [60, 900, 70, 300, 80, 1200]) { c.adv(100 + lag); m.tick(); }
  assert.deepEqual(m.snapshot().worst.map((w) => w.lagMs), [1200, 900, 300]);
});
test('start / stop drive the timer once', () => {
  let n = 0, cleared = 0; const c = clock();
  const m = createLagMonitor({ now: c.now, setTimer: () => { n++; return { unref() {} }; }, clearTimer: () => { cleared++; } });
  m.start(); m.start(); m.stop(); m.stop();
  assert.equal(n, 1); assert.equal(cleared, 1);
});
test('a spike says what the main thread did since the last tick; a smaller lag and a missing reading add nothing', () => {
  const c = clock(); let at = { userMs: 1000, sysMs: 500, cpuWaitMs: 20.2, majorFaults: 3 };
  const seen = []; const m = createLagMonitor({ now: c.now, sample: () => at && { ...at }, onSpike: (r) => seen.push(r) });
  at = { userMs: 1010, sysMs: 500, cpuWaitMs: 21, majorFaults: 3 }; c.adv(100); m.tick();
  at = { userMs: 1050, sysMs: 2400, cpuWaitMs: 1221.4, majorFaults: 5 }; c.adv(100 + 3500); m.tick();
  assert.deepEqual({ ...seen[0], at: undefined }, { at: undefined, lagMs: 3500, userMs: 40, sysMs: 1900, cpuWaitMs: 1200, majorFaults: 2 });
  c.adv(100 + 200); m.tick();
  at = null; c.adv(100 + 900); m.tick();
  assert.deepEqual(Object.keys(seen[1]), ['at', 'lagMs']);
  assert.deepEqual(m.snapshot().worst.map((w) => Object.keys(w).length), [6, 2, 2]);
});
test('thread times are read from /proc, a thread name with spaces included; anything unreadable is null', () => {
  const files = { '/proc/thread-self/stat': '7 (node a) b) S 1 1 1 0 -1 0 10 0 4 0 250 75 0 0 20 0 1 0 5', '/proc/thread-self/schedstat': '9000000 3000000 12\n' };
  assert.deepEqual(threadTimes((f) => files[f]), { userMs: 2500, sysMs: 750, cpuWaitMs: 3, majorFaults: 4 });
  assert.equal(threadTimes(() => { throw new Error('ENOENT'); }), null);
  assert.equal(threadTimes(() => 'junk'), null);
});
