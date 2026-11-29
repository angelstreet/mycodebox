// The reader follows the terminal (owner 2026-11-29: a click and new output showed 5 s and more late).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLiveSync, nextWarm, warmDue, WARM_BUSY_MS, WARM_IDLE_MS } from '../public/reader-sync.js';

function clock() {
  let t = 0, id = 0; const timers = new Map();
  const flush = () => new Promise((r) => setImmediate(r));
  return {
    now: () => t,
    setTimer: (fn, ms) => { timers.set(++id, { at: t + ms, fn }); return id; },
    clearTimer: (i) => timers.delete(i),
    async advance(ms) {
      const end = t + ms; await flush();
      for (;;) {
        const due = [...timers].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]); t = due[1].at; due[1].fn(); await flush();
      }
      t = end;
    },
  };
}

test('new terminal text refreshes at once, at most once a second, and once more when the screen goes quiet', async () => {
  const k = clock(), runs = [];
  const l = createLiveSync(() => { runs.push(k.now()); }, { gapMs: 1000, settleMs: 1500, ...k });
  l.poke('a');
  await k.advance(0);
  assert.deepEqual(runs, [0]);
  for (let i = 0; i < 4; i++) { await k.advance(200); l.poke('a'); }   // 200..800
  await k.advance(300);
  assert.deepEqual(runs, [0, 1000]);
  await k.advance(5000);
  assert.deepEqual(runs, [0, 1000, 2300]);   // the settle run, 1.5 s after the last poke
});

test('one run at a time: a poke during a slow answer gives exactly one more run', async () => {
  const k = clock(); let release, n = 0;
  const l = createLiveSync(() => { n++; return new Promise((r) => { release = r; }); }, { gapMs: 100, settleMs: 100000, ...k });
  l.poke('a'); await k.advance(500); l.poke('a'); l.poke('a'); await k.advance(500);
  assert.equal(n, 1);
  release(); await k.advance(0);
  assert.equal(n, 2);
});

test('warm: never loaded first, then by what changed; a quiet session is left alone', () => {
  const now = 1_000_000;
  const st = { replyHash: 'h', lastActivitySec: 500 };
  assert.equal(warmDue(undefined, st, now), true);
  assert.equal(warmDue({ at: now - 1000, hash: 'h' }, st, now), false);
  assert.equal(warmDue({ at: now - 1000, hash: 'old' }, st, now), true);
  assert.equal(warmDue({ at: now - WARM_BUSY_MS, hash: 'h' }, st, now), false);
  assert.equal(warmDue({ at: now - WARM_BUSY_MS, hash: 'h' }, { replyHash: 'h', lastActivitySec: 2 }, now), true);
  assert.equal(warmDue({ at: now - WARM_IDLE_MS, hash: 'h' }, st, now), true);
  assert.equal(warmDue({ at: now - 1000, hash: 'old', failed: true }, st, now), false);
  const status = { a: { lastActivitySec: 90 }, b: { lastActivitySec: 5 }, c: { lastActivitySec: 1 } };
  const warmed = new Map([['c', { at: 0, hash: '' }]]);
  assert.equal(nextWarm(status, warmed, { now }), 'b');
  assert.equal(nextWarm(status, warmed, { now, skip: (n) => n === 'b' }), 'a');
});

test('app wiring: new text pokes the visible reader, a click does too, every status warms the others', () => {
  const s = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(s, /if \(!first && visibleReader\(session\)\) \{ liveReader\.poke\(session\);/);
  assert.match(s, /liveReader\.poke\(name\);/);
  assert.match(s, /\n  warmReaders\(\);\n/);
  assert.match(s, /!state\.reader \|\| document\.hidden/);
  assert.match(s, /q\.set\('since', c\.fullHash\)/);
});
