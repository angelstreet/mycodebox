// The reader follows the session file, not the next pane tick (owner 2026-11-29: reader 2 s+ behind the terminal).
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, appendFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createTranscriptWatch } from '../transcript-watch.js';
import { makeTmp } from '../scripts/tmp-mark.js';

test('an append to a viewed session file is announced within 200 ms (real inotify)', async () => {
  const dir = makeTmp('transcript-watch-'), file = join(dir, 'abc.jsonl');
  writeFileSync(file, '{}\n');
  let resolve; const seen = new Promise((r) => { resolve = r; });
  const w = createTranscriptWatch({ findFile: async (sid) => (sid === 'abc' ? file : null), onChange: (s) => resolve(s) });
  await w.sync(new Map([['sess', 'abc']]));
  // The watcher is armed a moment after it is registered: inotify is armed at once, but macOS FSEvents is not, and an
  // append written before the watch is live is never seen. The settle is before the write, so the 200 ms budget below
  // still measures what the reader promises: how long after the write the ask follows.
  await new Promise((r) => setTimeout(r, 100));
  const t0 = Date.now();
  appendFileSync(file, '{"type":"assistant"}\n');
  const s = await Promise.race([seen, new Promise((r) => setTimeout(() => r('timeout'), 2000))]);
  w.stopAll();
  rmSync(dir, { recursive: true, force: true });
  assert.equal(s, 'sess');
  assert.ok(Date.now() - t0 < 200, `took ${Date.now() - t0} ms`);
});

test('only viewed sessions are watched; a new session id moves the watch; a burst is one ask; a missing file is not looked up every tick', async () => {
  const watchers = [], timers = [], asks = [], looked = [];
  let t = 0;
  const watch = (file, _o, cb) => { const w = { file, cb, closed: false, close() { this.closed = true; }, on() {} }; watchers.push(w); return w; };
  const w = createTranscriptWatch({
    findFile: async (sid) => { looked.push(sid); return sid === 'gone' ? null : `/f/${sid}`; },
    onChange: (s) => asks.push(s), watch, now: () => t,
    setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => {},
  });
  await w.sync(new Map([['a', 'one']]));
  assert.deepEqual(w.watched(), ['a']);
  watchers[0].cb('change'); watchers[0].cb('change'); watchers[0].cb('change');
  assert.equal(timers.length, 1);
  timers.shift()();
  assert.deepEqual(asks, ['a']);
  await w.sync(new Map([['a', 'two']]));   // /clear or resume: a new file
  assert.equal(watchers[0].closed, true);
  assert.equal(watchers[1].file, '/f/two');
  await w.sync(new Map());                 // the card was closed
  assert.equal(watchers[1].closed, true);
  assert.deepEqual(w.watched(), []);
  await w.sync(new Map([['b', 'gone']])); await w.sync(new Map([['b', 'gone']]));
  assert.equal(looked.filter((x) => x === 'gone').length, 1);
  t = 10001; await w.sync(new Map([['b', 'gone']]));
  assert.equal(looked.filter((x) => x === 'gone').length, 2);
});

test('wiring: the server announces file changes on the session socket and the reader asks at once', () => {
  const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /onChange: \(session\) => broadcast\(session, \{ type: 'transcript', session \}\)/);
  assert.match(server, /transcriptWatch\.sync\(new Map\(\[\.\.\.wsBySession\.keys\(\)\]/);
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /msg\.type === 'transcript'\) \{[^\n]*\n\s*if \(visibleReader\(msg\.session\)\) liveReader\.poke\(msg\.session\);/);
});
